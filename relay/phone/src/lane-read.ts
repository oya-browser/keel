// Chat journals resume from the latest sequence. Terminal transcripts instead replay from a
// bounded window with reader=1, so only the desktop runs lifecycle actions for that transcript.
import { type Api } from "./api";
import type { LaneInfo } from "./controller";
import { EMPTY, fold, followed, type LaneView } from "./fold";
import { follow } from "./follow";
import { speak, watcher } from "./speak";
import type { ServerEvent } from "./sse";

const RECENT_BYTES = 600_000;
const FURTHER = 4;
const MOST_BYTES = 8 * 1024 * 1024;
const FRAME_MS = 16;

/** Connection state for this lane, independent of the transport and the last visible turn. */
export type ReadState = "opening" | "reconnecting" | "failed" | "unavailable" | "live";

interface Options {
  project: string;
  info(): LaneInfo;
  transcript: boolean;
  initial: LaneView;
  draw(view: LaneView, state: ReadState): void;
  accepted(id: string): void;
  shown(id: string): void;
  steered?(seq: number, text: string): void;
}

function journal(lane: LaneInfo, view: LaneView) {
  const query = new URLSearchParams({ lane: lane.id, after: String(view.cursor) });
  if (lane.agent) query.set("provider", lane.agent);
  if (lane.wt) query.set("wt", lane.wt);
  const session = view.session ?? (lane.known ? lane.session : undefined);
  if (session) query.set("session", session);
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
  let finished = watcher();
  const ready = (event: ServerEvent) => event.event === "caught-up" || (transcript && (event.event === "fatal" || event.event === "ended"));
  const flush = () => {
    clearTimeout(due);
    due = undefined;
    options.draw(view.cut && bytes >= MOST_BYTES ? { ...view, cut: false } : view, state);
    const done = state === "live" && finished(view);
    if (done) speak(done);
  };
  const path = () => {
    const lane = options.info();
    if (transcript) {
      replay = EMPTY;
      finished = watcher();
    }
    return `/p/${options.project}/api/${transcript ? tail(lane, bytes) : journal(lane, view)}`;
  };
  function each(event: ServerEvent) {
    if (replay) {
      replay = followed(replay, event);
      if (!view.loaded || ready(event)) {
        if (event.event !== "fatal" || !view.loaded) view = replay;
      }
      if (ready(event)) replay = undefined;
    } else if (transcript) view = followed(view, event);
    else {
      const before = view.accepted;
      const shown = view.shown;
      const cursor = view.cursor;
      view = fold(view, event);
      if (view.cursor > cursor) for (const text of view.steered ?? []) options.steered?.(view.cursor, text);
      if (view.accepted && view.accepted !== before) options.accepted(view.accepted);
      if (view.shown && view.shown !== shown) options.shown(view.shown);
    }
    if (ready(event)) state = "live";
    due ??= setTimeout(flush, FRAME_MS);
  }
  if (transcript && !options.info().follows) {
    // The live grid and input use their own watch. Never tail an unassigned session.
    const ready = () => options.draw({ ...view, loaded: true }, "live");
    ready();
    return { get current() { return view; }, waitingForTranscript: true, restart: ready, dismiss(_id: string) {}, earlier() {}, close() {} };
  }
  const reader = follow(api, {
    path, ready, each,
    lost(missing) {
      state = missing ? "unavailable" : view.loaded ? "reconnecting" : "failed";
      flush();
    },
  });
  return {
    // A Send can arrive between folding a record and the next paint.
    get current() { return view; },
    waitingForTranscript: false,
    restart() {
      state = view.loaded ? "reconnecting" : "opening";
      flush();
      reader.restart();
    },
    dismiss(id: string) {
      view = { ...view, asked: view.asked.filter((card) => card.id !== id) };
    },
    earlier() {
      if (!transcript || bytes >= MOST_BYTES) return;
      bytes = Math.min(bytes * FURTHER, MOST_BYTES);
      reader.restart();
    },
    close() { clearTimeout(due); reader.close(); },
  };
}
