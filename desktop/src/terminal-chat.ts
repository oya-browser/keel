// One Terminal → Chat handoff per window. Consent belongs to one checkout and one agent socket.
import type { Endpoint } from "./api";
import type { Lane, Project } from "./store";
import { exitTerminal, terminalOwner, TerminalExitTimeout, type TerminalOwner } from "./typers";
import { sessionForLane } from "./lane-names";
import { sessionEnded } from "./activity";

type Step = "confirm" | "closing" | "force" | "failed" | "blocked";
/** Only the prompt is rendered. The target stays fixed through a timeout and a second confirmation. */
export interface ChatSwitch {
  lane: string; title: string; agent: Lane["agent"]; fresh: boolean;
  step: Step; message?: string;
}

interface Target extends Pick<Lane, "id" | "agent" | "project" | "wt" | "isolated" | "session" | "known"> {
  endpoint?: Endpoint; owner?: TerminalOwner;
}

interface Dependencies {
  read(): { lanes: Record<string, Lane>; projects: Record<string, Project>; chatSwitch?: ChatSwitch };
  show(prompt?: ChatSwitch): void;
  endpoint(project: string): Promise<Endpoint>;
  finish(lane: Lane): void;
  resume(lane: string): void;
}

const CHANGED = "This terminal changed. Check the lane and try again.";

/** A terminal that this window doesn't own is never an interrupt target. */
function blocked(lane: Lane, project: Project, owner?: TerminalOwner): string | undefined {
  if (lane.submitting || lane.receipt || lane.preparing) return "Resolve the pending message first.";
  const session = sessionForLane(lane, project.sessions);
  const endedElsewhere = lane.elsewhere && !owner && !project.error && sessionEnded(lane, session);
  if ((lane.elsewhere && !endedElsewhere) || (!owner && session?.live)) return "This conversation is running in another terminal.";
  if (lane.phoneOpen || (!owner && !endedElsewhere && (lane.running || lane.transcriptOpen))) return "Wait for this terminal to reconnect or finish, then try again.";
}

/** The first message can acquire its session while the dialog is open. Pin that ID as soon as
 * it is discovered, and never reuse authority for a replacement connection or checkout. */
function matches(target: Target, lane: Lane, project: Project): boolean {
  if (lane.interface !== "terminal" || lane.project !== target.project || lane.agent !== target.agent ||
      lane.wt !== target.wt || lane.isolated !== target.isolated || project.endpoint !== target.endpoint) return false;
  if (target.known || !lane.known) return target.known === lane.known && target.session === lane.session;
  if (!lane.session) return false;
  target.session = lane.session;
  target.known = true;
  return true;
}

/** The store owns streams and persistence. This controller alone decides when it can retire a PTY. */
export function createChatSwitch(deps: Dependencies) {
  let target: Target | undefined;
  let pending: AbortController | undefined;

  function cancelChatSwitch() {
    const previous = target;
    pending?.abort();
    pending = target = undefined;
    deps.show();
    if (previous) deps.resume(previous.id);
  }

  function eligible(to: Target): Lane | undefined {
    const state = deps.read(), lane = state.lanes[to.id], project = state.projects[to.project];
    const owner = terminalOwner(to.id);
    if (target !== to || !lane || !project || !matches(to, lane, project)) return;
    if (owner !== to.owner && (owner || !to.owner?.exited)) return;
    if (blocked(lane, project, to.owner)) return;
    return lane;
  }

  async function handoff(to: Target, prompt: ChatSwitch) {
    const wait = pending = new AbortController();
    deps.show({ ...prompt, step: "closing" });
    try {
      if (!to.endpoint) to.endpoint = await deps.endpoint(to.project);
      const current = () => !wait.signal.aborted && !!eligible(to);
      if (!current()) throw new Error(CHANGED);
      if (to.owner && !to.owner.exited) {
        await exitTerminal(to.id, { force: prompt.step === "force", current, signal: wait.signal });
      }
      const lane = eligible(to);
      if (!lane || (to.owner && !to.owner.exited)) throw new Error(CHANGED);
      pending = target = undefined;
      deps.finish(lane);
    } catch (error) {
      if (wait.signal.aborted || target !== to) return;
      pending = undefined;
      if (error instanceof TerminalExitTimeout && eligible(to)) {
        deps.show({ ...prompt, fresh: !to.known, step: "force" });
      } else {
        deps.show({ ...prompt, step: "failed", message: error instanceof Error ? error.message : "Couldn’t switch to Chat. Try again." });
      }
    }
  }

  async function request(lid: string) {
    const state = deps.read(), lane = state.lanes[lid];
    if (state.chatSwitch || !lane || lane.interface !== "terminal") return;
    const { id, title, project, wt, agent, session, isolated } = lane;
    const source = state.projects[project], owner = terminalOwner(id);
    if (!source) return;
    const message = blocked(lane, source, owner), fresh = !lane.known || !session;
    const prompt: ChatSwitch = { lane: id, title, agent, fresh, step: message ? "blocked" : "confirm", message };
    if (message) return deps.show(prompt);
    target = { id, project, wt, agent, session, isolated, known: lane.known, endpoint: source.endpoint, owner };
    if (owner || fresh) return deps.show(prompt);
    await handoff(target, prompt);
  }

  async function confirmChatSwitch(prompt: ChatSwitch) {
    if (deps.read().chatSwitch !== prompt || pending) return;
    if (prompt.step === "failed") {
      target = undefined;
      deps.show();
      return request(prompt.lane);
    }
    if (target && (prompt.step === "confirm" || prompt.step === "force")) await handoff(target, prompt);
  }

  return { request, confirmChatSwitch, cancelChatSwitch };
}
