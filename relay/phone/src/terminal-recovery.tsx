// An absent terminal needs an explicit launch. Connection retries only replace the reader.
import { Refused } from "./api";
import type { Controller, LaneInfo } from "./controller";
import { Icon, Spinner } from "./icons";
import type { TerminalState } from "./terminal-stream";

const OLD_DESKTOP = [404, 405];
const UNAVAILABLE = "Open this lane on your computer, then reconnect.";
const UPDATE_DESKTOP = "Update Oya Factory on your computer to 0.4.155 or later to open terminals from your phone. Or open this lane on your computer, then tap Reconnect.";

/** The phone cannot choose a replacement agent or turn an external session into its own. */
export function canOpen(lane: LaneInfo) {
  return lane.can_open_terminal === true && !!lane.session &&
    !lane.running && !lane.elsewhere && lane.interface === "terminal" && (!lane.isolated || !!lane.wt);
}

/** Verify the destination before and after the POST. Never replay an uncertain terminal command. */
export async function openTerminal(app: Pick<Controller, "act" | "store">, lane: LaneInfo) {
  const { open } = app.store.get();
  const current = () => {
    const state = app.store.get();
    const l = state.projects?.find((p) => p.id === open?.project)?.lanes.find((item) => item.id === lane.id);
    if (open && state.open?.scope === open.scope && open.lane === lane.id && state.status.kind === "online" &&
        l && !l.elsewhere && l.interface === "terminal" && l.agent === lane.agent && l.session === lane.session &&
        l.wt === lane.wt && l.isolated === lane.isolated) return l;
  };
  // A poll can report the new process as registered before its POST completes. That
  // disables another launch, but watching this same terminal is still correct.
  const before = current();
  if (!before || before.known !== lane.known || !canOpen(before)) throw new Error(UNAVAILABLE);
  const target = { lane: lane.id, provider: lane.agent, session: lane.session, known: lane.known, wt: lane.wt };
  const reply = await app.act<{ lane: string }>("/api/term/open", target).catch((error) => {
    if (error instanceof Refused && OLD_DESKTOP.includes(error.status))
      throw new Error("Update Oya Factory on your computer or open this lane there, then reconnect.");
    throw error;
  });
  if (!current() || reply?.lane !== lane.id) throw new Error(UNAVAILABLE);
}

interface Options {
  lane: LaneInfo;
  online: boolean;
  state: TerminalState;
  previous: boolean;
  why: string;
  pending: boolean;
  view(): void;
  launch(): void;
  reconnect(): void;
}

/** Keep scrollback above the actions. On first open use the empty space for a legible explanation. */
export function TerminalRecovery({ lane, state, online, previous, why, pending, view, launch, reconnect }: Options) {
  const loading = online && (state === "opening" || state === "restoring");
  const missing = online && (state === "missing" || state === "ended");
  const available = missing && canOpen(lane);
  const title = loading ? "Opening terminal…" : missing ? "Terminal closed" : "Terminal disconnected";
  const help = missing ? closedHelp(lane, available) : why || "Reconnect to see the latest output.";
  return (
    <section class={`term-recovery${previous ? " compact" : ""}`} aria-label="Terminal connection">
      <div class="recovery-copy" role="status">
        {!previous && <span class="terminal-mark">{loading ? <Spinner /> : <Icon name="terminal" size={28} />}</span>}
        <h2>{title}</h2>
        {!loading && <p>{help}</p>}
      </div>
      {!loading && <div class="recovery-actions">
        {lane.known && <button onClick={view}>View history</button>}
        <button class="primary" disabled={pending} onClick={available ? launch : reconnect}>
          {available ? "Open terminal" : "Reconnect"}
        </button>
      </div>}
    </section>
  );
}

/** An omitted capability identifies an older desktop. An explicit refusal is specific to the lane. */
function closedHelp(lane: LaneInfo, available: boolean) {
  if (available) return lane.known ? "Your computer will resume this session." : "Your computer will start this session.";
  return lane.can_open_terminal === undefined ? UPDATE_DESKTOP : UNAVAILABLE;
}
