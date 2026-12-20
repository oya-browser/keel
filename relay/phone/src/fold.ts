// One lane's chat journal, folded into what the page draws.
//
// The same fold the desktop window does (`desktop/src/store.ts`, `listen`), with the same
// reducer, so a turn reads the same on both screens. Nothing here knows which agent the lane
// drives: the journal is `turn` ops and facts for every one of them.
import { appendTranscript, applyFact, applyFrames, chatIdle, interrupt, restoreTranscript, type Conversation, type Fact, type Frame } from "../../../desktop/src/reduce";
import { capabilities } from "./chat-options";
import type { ServerEvent } from "./sse";

/** A card waiting for the person: a permission, a question, or something only the computer can answer. */
export interface Pending {
  id: string;
  lane: string;
  tool: string;
  command: string;
  input: Record<string, unknown> | null;
  session_id: string;
  reason?: string;
  provider?: string;
  kind?: string;
  choices?: { label: string; value: unknown }[];
}

export interface LaneView {
  conv: Conversation;
  capabilities?: ReturnType<typeof capabilities>;
  /** The last journal record folded; a reconnect resumes after it. */
  cursor: number;
  /** Keep the latest receipt even if the turn ended in the same paint. */
  accepted?: string;
  /** Receipt whose prompt has appeared in this journal. */
  shown?: string;
  /** Only fresh user blocks from the active runtime can settle a steering request. */
  steered?: string[];
  running: boolean;
  /** The journal up to now has been read. */
  loaded: boolean;
  /** Cards the agent's own runtime asked through the journal. */
  asked: Pending[];
  /** The conversation's id once the agent has said it, sent back with the next message. */
  session?: string;
  /** Why the last turn could not run, in the daemon's words. */
  error?: string;
  /** A followed lane has said whether its CLI is busy, which beats guessing from the last turn. */
  observed?: boolean;
  /** The lane's start was left out of what was read: there is more to ask for. */
  cut?: boolean;
  /** Opaque journal boundary. Only an explicit request can expand the current window. */
  before?: string;
  /** Compact metadata for transcript matches outside the rendered window. */
  context?: Conversation["turns"];
  details?: boolean;
  paging?: "loading" | "failed";
}

export const EMPTY: LaneView = { conv: { turns: [] }, cursor: 0, running: false, loaded: false, asked: [] };

/** The reducer preserves untouched turns. Layout changes, tab visits and catch-up alone
 * must not tell a reader there is a new message at the bottom. */
export function hasNewActivity(previous: LaneView, current: LaneView): boolean {
  const latest = current.conv.turns.at(-1);
  return !!latest && latest !== previous.conv.turns.at(-1);
}

interface Entry {
  seq: number;
  event: string;
  data: unknown;
}

const withoutSession = (frames: Frame[]) => frames.filter((f) => f.op !== "session");
const sessionOf = (frames: Frame[]) => frames.filter((f) => f.op === "session").at(-1)?.id as string | undefined;

type Apply = (view: LaneView, data: never) => Partial<LaneView>;

/** What each kind of journal record does to the lane. */
const RECORDS: { [event: string]: Apply | undefined } = {
  capabilities: (_view, data) => ({ capabilities: capabilities(data) }),
  accepted: (_view, data: { id?: string }) => ({ accepted: data.id, running: true, error: undefined }),
  snapshot: (view, data: { frames: Frame[] }) => ({ conv: restoreTranscript(view.conv, data.frames) }),
  append: (view, data: { frames: Frame[] }) => ({
    conv: appendTranscript(interrupt(view.conv), withoutSession(data.frames)),
    session: sessionOf(data.frames) ?? view.session,
  }),
  turn: (view, frames: Frame[]) => ({
    steered: frames.flatMap((f) => f.op === "text" && f.kind === "you" && typeof f.step === "string" &&
      f.step.startsWith("steer:") && typeof f.append === "string" ? [f.append] : []),
    conv: applyFrames(view.conv, withoutSession(frames)), session: sessionOf(frames) ?? view.session,
    shown: view.running && frames.some((f) => f.op === "open" && f.prompt != null) ? view.accepted : view.shown,
  }),
  fact: (view, fact: Fact) => ({ conv: applyFact(view.conv, fact) }),
  request: (view, card: Pending) => ({ asked: [...view.asked.filter((p) => p.id !== card.id), card] }),
  resolved: (view, done: { id: string }) => ({ asked: view.asked.filter((p) => p.id !== done.id) }),
  fatal: (_view, why: unknown) => ({ error: String(why) }),
  // Idle is the end of every way a turn can end: one the daemon could not close is closed here.
  idle: (view) => ({ running: false, asked: [], conv: chatIdle(view.conv) }),
};

/** Fold one event from `/api/chat/events` into the lane. */
export function fold(view: LaneView, event: ServerEvent): LaneView {
  return foldJournal(view, event);
}

/** Notify the live reader only for new turn records. Snapshots can restore completed
 * replies too, but they do not represent new speech or a new delivery. */
export function foldJournal(view: LaneView, event: ServerEvent, onTurn?: (before: Conversation, after: Conversation) => void): LaneView {
  if (event.event === "page") {
    const { before, session, context, details } = JSON.parse(event.data);
    const prior: LaneView | undefined = context?.length ? context.reduce(entry, EMPTY) : undefined;
    return { ...view, context: prior?.conv.turns, capabilities: view.capabilities ?? prior?.capabilities, details, cut: !!before, before: before ?? undefined, session: session ?? view.session };
  }
  if (event.event === "caught-up") {
    const { running } = JSON.parse(event.data);
    return { ...view, loaded: true, running: !!running, conv: running === false ? chatIdle(view.conv) : view.conv };
  }
  if (event.event !== "record") return view;
  const record: Entry = JSON.parse(event.data);
  const next = entry(view, record);
  if (record.event === "turn" && next.cursor > view.cursor) onTurn?.(view.conv, next.conv);
  return next;
}

function entry(view: LaneView, record: Entry): LaneView {
  if (record.seq <= view.cursor) return view;
  // A journal read from its start replaces whatever was drawn.
  let base = view.cursor === 0 ? { ...view, conv: EMPTY.conv } : view;
  const prior = record.event === "snapshot" || record.event === "append" ? view.context : undefined;
  if (prior) base = { ...base, context: undefined, conv: { ...base.conv, turns: prior.concat(base.conv.turns) } };
  const apply = RECORDS[record.event];
  const result = { ...base, steered: undefined, ...apply?.(base, record.data as never), cursor: record.seq };
  // The reducer reuses unmatched objects. Only matched turns can inherit previous metadata.
  if (prior) result.conv.turns = result.conv.turns.filter((t) => !prior.includes(t));
  return result;
}

const lastOpen = (conv: Conversation) => {
  const last = conv.turns.at(-1);
  return !!last && !last.closed;
};

/** What each event of a followed transcript (`/api/session/tail?ops=1`) does to the lane. */
const FOLLOWED: { [event: string]: Apply | undefined } = {
  turn: (view, frames: Frame[]) => {
    const conv = applyFrames(view.conv, withoutSession(frames));
    return { conv, running: view.observed ? view.running : lastOpen(conv) };
  },
  fact: (view, fact: Fact) => ({ conv: applyFact(view.conv, fact) }),
  observation: (_view, seen: { running?: boolean }) => ({ running: !!seen.running, observed: true }),
  // The CLI went away: whatever was running is over.
  ended: (view) => ({ loaded: true, running: false, conv: interrupt(view.conv) }),
  // No transcript yet (nothing typed in it): a wait, retried by the stream, never an error.
  fatal: () => ({ loaded: true }),
  // The read began partway into the conversation.
  truncated: () => ({ cut: true }),
};

/** Fold one event from a terminal or outside lane's followed transcript into the lane. */
export function followed(view: LaneView, event: ServerEvent): LaneView {
  if (event.event === "caught-up") return { ...view, loaded: true };
  const apply = FOLLOWED[event.event];
  if (!apply) return view;
  let data: unknown = event.data;
  try {
    data = JSON.parse(event.data);
  } catch {
    // `ended` and `fatal` carry plain words.
  }
  return { ...view, ...apply(view, data as never) };
}
