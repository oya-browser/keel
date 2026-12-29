// What each lane's agent terminal accepts as typed input. Keel's own prompts — "fix this
// finding", a background job's report — go in the way a person's would, into the CLI's own
// composer, so the CLI queues them, shows them and owns them like anything else typed there.
import { EXIT_INTERRUPT_MS, TERMINAL_EXIT_MS } from "./chat-constants";

/** Only this registration can confirm its agent exited, even if another one takes the same lane. */
export interface TerminalOwner { readonly exited: boolean; readonly closing: boolean }
interface Connection {
  write(text: string): boolean | void; focus?(): void; force?(): boolean;
  visible: boolean; visibility: symbol;
  owner: { exited: boolean; closing: boolean };
  listeners: Set<(normal: boolean) => void>;
}
const typers = new Map<string, Connection>();

/** A hidden terminal still has an owner. Handoffs must follow that owner across dialog focus changes. */
export const terminalOwner = (lane: string): TerminalOwner | undefined => typers.get(lane)?.owner;

/** A paste cannot migrate to a reconnected or newly visible terminal after validation. */
export interface TerminalLease { current(): boolean; focus(): void }

function deliver(connection: Connection | undefined, text: string): boolean {
  if (!connection || connection.owner.closing) return false;
  try { return connection.write(text) !== false; } catch { return false; }
}

/** Registration belongs to this socket; older cleanup cannot remove its replacement. */
export function register(lane: string, type: (text: string) => boolean | void, options: { visible?: boolean; focus?(): void; force?(): boolean } = {}) {
  const previous = typers.get(lane);
  const connection: Connection = { write: type, ...options, visible: options.visible ?? true, visibility: Symbol(), owner: { exited: false, closing: false }, listeners: new Set() };
  typers.set(lane, connection);
  previous?.listeners.forEach((finish) => finish(false));
  const unregister = (normal = true) => {
    if (typers.get(lane) === connection) {
      typers.delete(lane);
      connection.owner.exited = normal;
      connection.listeners.forEach((finish) => finish(normal));
    }
  };
  return Object.assign(unregister, { visible(value: boolean) {
    if (connection.visible !== value) { connection.visible = value; connection.visibility = Symbol(); }
  } });
}

/** Capture current ownership and visibility, including a switch away and back. */
export function terminalLease(lane: string): TerminalLease | undefined {
  const connection = typers.get(lane);
  if (!connection?.visible || connection.owner.closing) return;
  const visibility = connection.visibility;
  const current = () => typers.get(lane) === connection && !connection.owner.closing && connection.visible && connection.visibility === visibility;
  return { current, focus: () => { try { if (current()) connection.focus?.(); } catch { /* Input was accepted; a lost focus must not report failed delivery. */ } } };
}

/// Type `text` into the lane's agent and press Enter. `false` when the lane has no terminal open.
export function typeInto(lane: string, text: string, lease?: TerminalLease): boolean {
  if (lease && !lease.current()) return false;
  // Bracketed paste, so a multi-line prompt is one message and not one per line — with every
  // control character but newline and tab removed first. What gets typed includes a background
  // job's own output, and an ESC in it could close the paste early and type the rest as keys.
  return deliver(typers.get(lane), `\x1b[200~${clean(text)}\x1b[201~\r`);
}

/// Paste `text` into the lane's agent without pressing Enter — dropped paths, for the person to
/// finish the sentence around. `false` when the lane has no terminal open.
export function pasteInto(lane: string, text: string, lease?: TerminalLease): boolean {
  if (lease && !lease.current()) return false;
  return deliver(typers.get(lane), `\x1b[200~${clean(text)}\x1b[201~`);
}

/// Text with no terminal control characters left in it: C0 except tab and newline, DEL, and C1.
export function clean(text: string): string {
  // eslint-disable-next-line no-control-regex -- matching control characters is the point.
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

export function interruptTerminal(lane: string): boolean {
  return deliver(typers.get(lane), "\x03");
}

export function terminalConnected(lane: string): boolean { return typers.has(lane); }

/** Only a normal-exit timeout can offer a second, explicitly destructive action. */
export class TerminalExitTimeout extends Error {}

interface ExitOptions { force?: boolean; current?(): boolean; signal?: AbortSignal }
/** Keep the original socket until the server confirms exit. Abandoning the request stops future
 * keystrokes and timers, but cannot undo an interrupt already sent. */
export function exitTerminal(lane: string, { force, current, signal }: ExitOptions = {}): Promise<void> {
  const type = typers.get(lane);
  if (!type) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let second: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => finish(new Error("The terminal changed or disconnected. Try again."));
    const closed = (normal: boolean) => normal ? finish() : cancel();
    const finish = (error?: Error) => {
      clearTimeout(timeout); clearTimeout(second);
      type.listeners.delete(closed);
      signal?.removeEventListener("abort", cancel);
      if (error) reject(error); else resolve();
    };
    const timeout = setTimeout(() => finish(force
      ? new Error("Couldn’t confirm the terminal closed. Exit the agent in Terminal and retry.")
      : new TerminalExitTimeout("The terminal did not exit.")), TERMINAL_EXIT_MS);
    const send = () => {
      if (signal?.aborted || typers.get(lane) !== type || (current && !current())) return cancel();
      try {
        // A sent close is irreversible even if the person stops waiting before the reply.
        if (type.owner.closing) return;
        if (!force) { if (!deliver(type, "\x03")) cancel(); return; }
        if (!type.force?.()) return cancel();
        type.owner.closing = true;
      } catch { cancel(); }
    };
    type.listeners.add(closed);
    signal?.addEventListener("abort", cancel);
    if (!force) second = setTimeout(send, EXIT_INTERRUPT_MS);
    send();
  });
}
