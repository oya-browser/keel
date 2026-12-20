// Chat journals resume from the latest sequence. Terminal transcripts instead replay from a
// bounded window with reader=1, so only the desktop runs lifecycle actions for that transcript.
import { type Api } from "./api";
import type { LaneInfo } from "./controller";
import { EMPTY, fold, foldJournal, followed, type LaneView } from "./fold";
import { follow } from "./follow";
import { refreshReply, watcher } from "./speak";
import type { ServerEvent } from "./sse";

const RECENT_BYTES = 600_000;
const FURTHER = 4;
const MOST_BYTES = 8 * 1024 * 1024;
const FRAME_MS = 16;
// Also release the transcript when a terminal is missing or its module cannot load.
const HISTORY_FALLBACK_MS = 1500;
/** The first render and each subsequent request cover the same number of turns. */
export const RECENT_TURNS = 30;

/** Connection state for this lane, independent of the transport and the last visible turn. */
export type ReadState = "opening" | "reconnecting" | "failed" | "unavailable" | "live";

interface Options {
  project: string;
  info(): LaneInfo;
  transcript: boolean;
  reconcile: boolean;
  defer?: boolean;
  initial: LaneView;
  draw(view: LaneView, state: ReadState): void;
  accepted(id: string): void;
  shown(id: string): void;
  steered?(seq: number, text: string): void;
}

function journal(lane: LaneInfo, view: LaneView, recent: boolean, before?: string) {
  const query = new URLSearchParams({ lane: lane.id, after: String(view.cursor) });
  if (lane.agent) query.set("provider", lane.agent);
  if (lane.wt) query.set("wt", lane.wt);
  const session = view.session ?? (lane.known ? lane.session : undefined);
  if (session) query.set("session", session);
  if (!view.cursor && recent) query.set("recent", String(RECENT_TURNS));
  if (before) query.set("before", before);
  return `chat/events?${query}`;
}

function tail(lane: LaneInfo, bytes: number) {
  const query = new URLSearchParams({ id: lane.session ?? "", agent: lane.agent, ops: "1", from: "0", reader: "1", window: String(bytes) });
  if (lane.wt) query.set("wt", lane.wt);
  return `session/tail?${query}`;
}

/** Fold before painting to keep the resume cursor ahead of the frame timer. A transcript
 * replacement is staged until caught up, leaving the last good view readable on a drop. */
export function readLane(api: Api, options: Options) {
  const { transcript } = options;
  let view = options.initial;
  let replay: LaneView | undefined;
  let bytes = RECENT_BYTES;
  let state: ReadState = view.loaded ? "reconnecting" : "opening";
  let due: ReturnType<typeof setTimeout> | undefined;
  const finished = watcher();
  const base = `/p/${options.project}/api/`;
  let expansion: ReturnType<Api["stream"]> | undefined;
  let concurrent: ServerEvent[] = [];
  const ready = (event: ServerEvent) => event.event === "caught-up" || (transcript && (event.event === "fatal" || event.event === "ended"));
  const flush = () => {
    clearTimeout(due);
    due = undefined;
    options.draw(view.cut && bytes >= MOST_BYTES ? { ...view, cut: false } : view, state);
  };
  const path = () => {
    const lane = options.info();
    if (transcript) replay = EMPTY;
    return base + (transcript ? tail(lane, bytes) : journal(lane, view, !options.reconcile));
  };
  function each(event: ServerEvent) {
    const replacing = replay && view.conv;
    if (replay) {
      replay = followed(replay, event);
      if (ready(event)) {
        if (event.event !== "fatal" || !view.loaded) view = replay;
        else if (view.paging) view = { ...view, paging: "failed" };
        replay = undefined;
      }
    } else if (transcript) {
      const before = view.conv;
      view = followed(view, event);
      if (state === "live" && event.event === "turn") finished(before, view.conv);
    } else {
      const before = view.accepted;
      const shown = view.shown;
      const cursor = view.cursor;
      view = foldJournal(view, event, state === "live" ? finished : undefined);
      if (expansion && view.cursor > cursor) concurrent.push(event);
      if (view.cursor > cursor) for (const text of view.steered ?? []) options.steered?.(view.cursor, text);
      if (view.accepted && view.accepted !== before) options.accepted(view.accepted);
      if (view.shown && view.shown !== shown) options.shown(view.shown);
    }
    if (event.event === "caught-up") refreshReply(view.conv, replacing);
    if (ready(event)) state = "live";
    if (state === "live" && !replay) due ??= setTimeout(flush, FRAME_MS);
  }
  function cancelPage() {
    expansion?.stop();
    expansion = undefined;
    concurrent = [];
    if (view.paging === "loading") view = { ...view, paging: "failed" };
  }
  // Only the main reader owns delivery, approvals and running state. Replay the expanded
  // window up to our original cursor and fold any live arrivals into it before swapping.
  async function expand(before: string) {
    const through = view.cursor;
    const page = expansion = api.stream(base + journal(options.info(), EMPTY, true, before), ready);
    let older = EMPTY;
    try {
      for await (const event of page.events) {
        if (expansion !== page) return;
        older = fold(older, event);
        if (older.cursor === through) {
          const { conv, cut, before, capabilities } = concurrent.reduce(fold, older);
          // Keep stable keys on the already mounted suffix, including repeated prompts.
          const prior = view.conv.turns;
          const offset = conv.turns.length - prior.length;
          for (let i = 0; i < prior.length && offset >= 0; i++) conv.turns[offset + i].id = prior[i].id;
          // Startup may be the only time models are advertised. Never overwrite a newer live list.
          view = { ...view, conv, cut, before, capabilities: view.capabilities ?? capabilities, details: false, paging: undefined };
          return;
        }
        if (older.cursor > through || ready(event)) break;
      }
    } catch {
      // A failed history request never tears down the live reader.
    } finally {
      if (expansion === page) { cancelPage(); flush(); }
    }
  }
  if (transcript && !options.info().follows) {
    // The live grid and input use their own watch. Never tail an unassigned session.
    const ready = () => options.draw({ ...view, loaded: true }, "live");
    ready();
    return { get current() { return view; }, waitingForTranscript: true, start() {}, restart: ready, dismiss(_id: string) {}, earlier() {}, close() {} };
  }
  const watch = () => follow(api, {
    path, ready, each,
    lost(missing) {
      cancelPage();
      state = missing ? "unavailable" : view.loaded ? "reconnecting" : "failed";
      flush();
    },
  });
  let reader: ReturnType<typeof follow> | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const start = () => { clearTimeout(fallback); reader ??= watch(); };
  if (options.defer) fallback = setTimeout(start, HISTORY_FALLBACK_MS);
  else start();
  return {
    // A Send can arrive between folding a record and the next paint.
    get current() { return view; },
    waitingForTranscript: false,
    start,
    restart() {
      cancelPage();
      state = view.loaded ? "reconnecting" : "opening";
      flush();
      if (reader) reader.restart();
      else start();
    },
    dismiss(id: string) {
      view = { ...view, asked: view.asked.filter((card) => card.id !== id) };
    },
    earlier() {
      if (!view.cut || view.paging === "loading" || state !== "live") return;
      if (transcript) {
        if (!view.paging) bytes = Math.min(bytes * FURTHER, MOST_BYTES);
        reader?.restart();
      } else if (view.before) void expand(view.before);
      else return;
      view = { ...view, paging: "loading" };
      flush();
    },
    close() { clearTimeout(due); clearTimeout(fallback); cancelPage(); reader?.close(); },
  };
}
