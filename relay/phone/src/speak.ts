// Read-aloud: the phone speaks a finished reply in the lane on screen, on the device's own voice.
// Off unless the person turns it on; stopped by Send, a tap, leaving the lane or the app hiding.
import type { Conversation, Turn } from "../../../desktop/src/reduce";

const KEY = "oya-factory.read-aloud";
const START_MS = 5000;
const CHUNK_MS = 60_000;
const CHARS = 240;

type Playback = "idle" | "starting" | "playing" | "blocked";
let playback: Playback = "idle";
let current: SpeechSynthesisUtterance | undefined;
let requested: Turn | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let visit: boolean | undefined;
const queue: string[] = [];
const listeners = new Set<() => void>();

/** Settings can explain an unavailable speech engine even on a paired phone. */
export function canSpeak(): boolean {
  try { return typeof speechSynthesis === "object" && !!speechSynthesis && typeof SpeechSynthesisUtterance === "function"; }
  catch { return false; }
}

/** Only explicit opt-in permits speech, including when storage is unavailable. */
export function readAloud(): boolean {
  try { return visit ?? localStorage.getItem(KEY) === "on"; } catch { return visit ?? false; }
}

/** Keep a failed playback attempt independent from the person's preference. */
export function setReadAloud(on: boolean) {
  try { localStorage.setItem(KEY, on ? "on" : "off"); visit = undefined; } catch { visit = on; }
  if (on) unlock();
  else hush();
  notify();
}

/** The switch and lane header share the same playback owner across tab changes. */
export function onReadAloud(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function notify() { listeners.forEach((l) => l()); }

function update(next: Playback) {
  if (next === "idle") requested = undefined;
  if (playback === next) return;
  playback = next;
  notify();
}

/** Expose engine acknowledgement separately from an attempt still waiting for audio. */
export const reading = () => playback;
/** Starting is cancellable too, even if the engine never acknowledges the request. */
export const isSpeaking = () => !!current;

function reset(state: "idle" | "blocked") {
  clearTimeout(timer);
  current = undefined;
  queue.length = 0;
  // A cancel can synchronously report the old utterance's end or error.
  try { if (canSpeak()) speechSynthesis.cancel(); } catch { /* A broken voice cannot block input. */ }
  update(state);
}

/** Stop pending and audible replies, including any remaining sections of a long answer. */
export function hush() { reset("idle"); }

/** Let a user gesture prime the engine. Actual playback still checks for a start event. */
export function unlock() {
  if (!readAloud() || !canSpeak() || current) return;
  try { speechSynthesis.speak(new SpeechSynthesisUtterance("")); } catch { /* Retry with real text. */ }
}

/** Interruption belongs to the Send gesture, before waiting on terminal or network I/O. */
export function beforeSend() {
  hush();
  unlock();
}

/** What of a turn is read: its prose in order, the reply and not the reasoning or the tools, with
 *  markdown taken out and a code block said as "code". */
export function reply(turn: Turn): string {
  return turn.steps
    .filter((s) => s.startsWith("b:"))
    .map((s) => turn.blocks[s.slice(2)])
    .filter((b) => b?.kind === "say")
    .map((b) => plain(b.text))
    .join("\n")
    .trim();
}

// Follow Markdown's line-based fences. A different marker inside a block is content.
function plain(md: string): string {
  let fence: string | undefined;
  let depth = 0;
  return md.split(/\r\n?|\n/).map((line) => {
    const [, quote, marker] = /^((?:\s*>)*)\s*(```|~~~)?/.exec(line)!;
    const level = quote.split(">").length;
    // Leaving a quoted block also closes any unclosed fence inside it.
    if (fence && level >= depth) {
      if (level === depth && marker === fence) fence = undefined;
      return "";
    }
    depth = level;
    fence = marker;
    return marker ? "code." : line.slice(quote.length).trimStart();
  }).join("\n")
    .replace(/`([^`]*)`/g, "$1")
    // Stop at the next opener, and consume any unfinished URL once. Rescanning the
    // suffix for each unmatched bracket can stall a lane opening on a large reply.
    .replace(/(!?)\[([^\[\]]*)\]\([^)]*(?:\)|$)/g, (all, image, label) => all.endsWith(")") ? image ? "" : label : all)
    .replace(/^(#{1,6}|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~]+?)\1/g, "$2")
    .replace(/^\|.*\|$/gm, (row) => row.replace(/\|/g, " ").replace(/-{3,}/g, ""))
    .replace(/[ \t]+/g, " ")
    .trim();
}

const hidden = () => typeof document === "object" && document.visibilityState === "hidden";
const prose = new WeakMap<Turn, string>();

/** A silent history load can still offer a deliberate tap. Cache cleaned prose by
 * immutable turn so ongoing terminal paints never reparse the previous answer. */
function readable(turn: Turn) {
  if (turn.closed !== "done" && turn.closed !== "caught-up") return false;
  if (!prose.has(turn)) prose.set(turn, reply(turn));
  return !!prose.get(turn);
}

/** A reconnect can temporarily replace the transcript with older history. A retry
 * still belongs to the attempted reply until playback ends or the person leaves. */
export function latestReply(turns: Turn[]) {
  return requested ?? turns.findLast(readable);
}

/** A newer answer may have finished offline. Advance the manual action silently once
 * catch-up succeeds, unless a replacement transcript ends at a known older answer. */
export function refreshReply(conv: Conversation, previous?: Conversation) {
  if (!requested) return;
  const latest = conv.turns.findLast(readable);
  if (!latest) return;
  if (latest.key && previous?.turns.some((t) => t.key === latest.key && readable(t))) return;
  requested = latest;
}

// Bound the work and wait for one utterance. Preserve words and surrogate pairs at the cut.
function chunk(text: string): string {
  if (text.length <= CHARS) return text;
  const head = text.slice(0, CHARS);
  const space = Math.max(head.lastIndexOf(" "), head.lastIndexOf("\n"));
  return head.slice(0, space > 0 ? space : /[\uD800-\uDBFF]$/.test(head) ? -1 : CHARS);
}

function next() {
  if (!queue.length) return update("idle");
  if (hidden() || !readAloud() || !canSpeak()) return hush();
  const text = chunk(queue[0]);
  queue[0] = queue[0].slice(text.length).trimStart();
  if (!queue[0]) queue.shift();
  try {
    const u = current = new SpeechSynthesisUtterance(text);
    const failed = () => { if (current === u) reset("blocked"); };
    u.onerror = failed;
    u.onstart = () => {
      if (current !== u) return;
      clearTimeout(timer);
      timer = setTimeout(failed, CHUNK_MS);
      update("playing");
    };
    u.onend = () => {
      if (current !== u) return;
      clearTimeout(timer);
      current = undefined;
      next();
    };
    timer = setTimeout(failed, START_MS);
    if (playback !== "playing") update("starting");
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);
  } catch { reset("blocked"); }
}

/** Start directly inside a tap to recover from autoplay refusal. Live completions queue
 * behind the current reply so two answers arriving together cannot cancel each other. */
export function speak(turn: Turn, append = false) {
  if (hidden() || !readAloud() || !canSpeak() || !readable(turn)) return;
  if (!append || !current) hush();
  requested = turn;
  queue.push(prose.get(turn)!);
  if (!current) next();
}

/** Compare only the previous tail and new turns in one live fold. A complete answer can
 * arrive before its first paint. Reopening a previously closed key is a replay. */
export function watcher(deliver = (turn: Turn) => speak(turn, true)) {
  let closed: string | undefined;
  return (before: Conversation, after: Conversation) => {
    const last = before.turns.at(-1);
    if (last?.closed) closed = last.id;
    for (let i = Math.max(0, before.turns.length - 1); i < after.turns.length; i++) {
      const turn = after.turns[i];
      if (turn.closed !== "done" || turn.id === closed) continue;
      closed = turn.id;
      deliver(turn);
    }
  };
}

// The lock screen and the app switcher end it: hands-free stops where the screen does.
if (typeof document === "object") document.addEventListener("visibilitychange", () => hidden() && hush());

// Another visible window can revoke permission during the current utterance.
if (typeof window === "object") window.addEventListener("storage", (event) => {
  if (event.key !== KEY && event.key !== null) return;
  visit = undefined;
  if (!readAloud()) hush();
  notify();
});
