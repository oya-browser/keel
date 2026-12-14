// Read-aloud: the phone speaks a finished reply in the lane on screen, on the device's own voice.
// Off unless the person turns it on; stopped by Send, a tap, leaving the lane or the app hiding.
import type { Turn } from "../../../desktop/src/reduce";

const KEY = "oya-factory.read-aloud";

/** Whether this phone can speak at all. Where it cannot, the switch is not drawn. */
export const canSpeak = () => typeof speechSynthesis === "object" && typeof SpeechSynthesisUtterance === "function";

export function readAloud(): boolean {
  try { return localStorage.getItem(KEY) === "on"; } catch { return false; }
}

/** Turned on from a tap, which is when iOS lets a page speak: an empty utterance unlocks it. */
export function setReadAloud(on: boolean) {
  try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* storage off: lasts the visit */ }
  if (on && canSpeak()) speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  if (!on) hush();
  listeners.forEach((l) => l());
}

const listeners = new Set<() => void>();
/** For the switch and the speaking pill to redraw. */
export function onReadAloud(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The utterance being read, if any: a cancelled one reports its end late, after the next has
 *  begun, so only the current one may say reading is over. */
let current: SpeechSynthesisUtterance | undefined;
export const isSpeaking = () => !!current;

/** Stop whatever is being read. Cancels every time, so a flag that is wrong cannot keep it going. */
export function hush() {
  if (!canSpeak()) return;
  speechSynthesis.cancel();
  if (!current) return;
  current = undefined;
  listeners.forEach((l) => l());
}

/** On a tap (Send): iOS lets a page speak only once a tap has, and a relaunch forgets it. */
export function unlock() {
  if (readAloud() && canSpeak() && !current) speechSynthesis.speak(new SpeechSynthesisUtterance(""));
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

function plain(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, " code. ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~]+?)\1/g, "$2")
    .replace(/^\|.*\|$/gm, (row) => row.replace(/\|/g, " ").replace(/-{3,}/g, ""))
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Speak a turn's reply, if read-aloud is on and there is something to say. */
export function speak(turn: Turn) {
  if (!readAloud() || !canSpeak()) return;
  const text = reply(turn);
  if (!text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.onend = u.onerror = () => {
    if (current !== u) return;
    current = undefined;
    listeners.forEach((l) => l());
  };
  current = u;
  speechSynthesis.speak(u);
  listeners.forEach((l) => l());
}

/** Which turn to read, given the views a lane is drawn from in order: only a turn this screen
 *  saw open after the lane had loaded, and only when it ends as done — so a replay, a stop or a
 *  failure is never read, and a turn is read once. Returns the watcher for one lane. */
export function watcher(): (view: { loaded: boolean; conv: { turns: Turn[] } }) => Turn | undefined {
  let open: string | undefined;
  return (view) => {
    const last = view.conv.turns.at(-1);
    if (!view.loaded || !last) return undefined;
    if (!last.closed) { open = last.id; return undefined; }
    if (open !== last.id) return undefined;
    open = undefined;
    return last.closed === "done" ? last : undefined;
  };
}

// The lock screen and the app switcher end it: hands-free stops where the screen does.
if (typeof document === "object") document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && hush());
