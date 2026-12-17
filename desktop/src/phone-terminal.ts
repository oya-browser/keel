// A phone can restore a published agent terminal, but it cannot choose a command, switch
// the active desktop lane, take over another process or release a pending desktop message.
import type { Lane } from "./store";
import type { Endpoint } from "./api";
import { terminalConnected } from "./typers";

interface Target {
  lane: string;
  provider: string;
  session: string;
  known: boolean;
  wt?: string | null;
}

/** A short-lived launch request belongs to this exact desktop project connection. */
export interface PhoneTerminal {
  target: Target;
  expires: number;
  path: string;
  endpoint: Endpoint;
}

function idle(l: Lane): boolean {
  return !l.running && !l.submitting && !l.transcriptOpen && !l.waiting && !l.receipt &&
    !l.pending.length && !l.queued.length && !l.elsewhere && !terminalConnected(l.id);
}

/** Recheck after preparation and lazy imports. A changed lane must never start another CLI. */
export function canRestore(request: PhoneTerminal, lane?: Lane, endpoint?: Endpoint): boolean {
  const { target, path, expires } = request;
  if (!lane || !Number.isFinite(expires) || expires <= Date.now() || request.endpoint !== endpoint) return false;
  if (lane.project !== path || lane.id !== target.lane || lane.interface !== "terminal" || !idle(lane)) return false;
  if ((lane.agent !== "claude" && lane.agent !== "codex") || lane.agent !== target.provider) return false;
  if (!lane.session || lane.session !== target.session || lane.known !== target.known) return false;
  return (lane.known || !lane.conv.turns.length) && (!lane.isolated || !!lane.wt) && lane.wt === (target.wt ?? undefined);
}

/** Reject delayed, duplicate and mismatched events before mounting a hidden terminal. */
export function phoneTerminal(path: string, endpoint: Endpoint, lanes: Record<string, Lane>, event: unknown): PhoneTerminal | undefined {
  const data = (event as { data?: { target: Target; expires: number } })?.data;
  if (!data?.target?.lane) return;
  const request = { target: data.target, expires: data.expires, path, endpoint };
  const lane = lanes[request.target.lane];
  if (!canRestore(request, lane, endpoint) || lane.phoneOpen) return;
  const duplicate = Object.values(lanes).some((other) => other.id !== lane.id &&
    other.agent === lane.agent && other.session === lane.session);
  return duplicate ? undefined : request;
}
