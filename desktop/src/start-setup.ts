// What one press of Start does before the lane opens: Git, the agent and its sign-in, each only
// when it is missing. A second press goes on from whatever is left, because each step looks first.
import { useEffect, useRef, useState } from "react";
import { get, type Endpoint } from "./api";
import { ensureTool, signInTool } from "./tools";
import { AGENT_NAME, useStore, type Agent } from "./store";
import type { Stream } from "./streams";

/** One coding agent as `GET /api/coding-agents` reports it. */
export interface AgentState { id: string; installed: boolean; signed_in: boolean | null; can_sign_in: boolean }

/** How long the cards wait for the agents to be looked at. */
const CHECK_MS = 10_000;

/** What is left to do for one agent: `undefined` while it is not known. */
export function left(state?: AgentState): "install" | "sign-in" | "nothing" | undefined {
  if (!state) return undefined;
  if (!state.installed) return "install";
  return state.signed_in === false && state.can_sign_in ? "sign-in" : "nothing";
}

const read = (ep: Endpoint) => get<AgentState[]>(ep, "/api/coding-agents");

export interface Setup { doing?: string; page?: string; failed?: string; stopped?: boolean }

/** Set `agent` up. True when the lane can open; false when a newer press or Cancel took over. */
export async function setUp(ep: Endpoint, agent: Agent, say: (s: Setup) => void, opened: (s: Stream) => void): Promise<void> {
  await ensureTool(ep, agent, (doing) => { if (doing) say({ doing }); }, opened);
  const state = (await read(ep)).find((a) => a.id === agent);
  if (left(state) !== "sign-in") return;
  const doing = `Finish signing in to ${AGENT_NAME[agent]} in your browser.`;
  say({ doing });
  await signInTool(ep, agent, (page) => say({ doing, page }), opened);
}

/** The Start dialog's state: what each agent needs, and the set-up under way. */
export function useSetup(path: string | undefined, ready: () => void) {
  const [agents, setAgents] = useState<AgentState[] | null>();
  const [setup, setSetup] = useState<Setup>({});
  const run = useRef<{ stream?: Stream }>(undefined);
  useEffect(() => {
    if (!path) return;
    let live = true;
    const put = (value: AgentState[] | null) => { if (live) setAgents((now) => value ?? now ?? null); };
    const late = setTimeout(() => put(null), CHECK_MS);
    setSetup({}); setAgents(undefined);
    useStore.getState().ensure(path).then(read).then(put, () => put(null));
    return () => { live = false; clearTimeout(late); run.current?.stream?.close(); run.current = undefined; };
  }, [path]);
  // What finished before a stop or a failure is on the cards too, which said "Not installed" still.
  const look = () => { if (path) void useStore.getState().ensure(path).then(read).then(setAgents, () => {}); };
  async function start(agent: Agent) {
    if (!path || run.current) return;
    const mine: { stream?: Stream } = {};
    run.current = mine;
    const say = (s: Setup) => { if (run.current === mine) setSetup(s); };
    say({ doing: `Getting ${AGENT_NAME[agent]} ready…` });
    try {
      await setUp(await useStore.getState().ensure(path), agent, say, (s) => { if (run.current === mine) mine.stream = s; else s.close(); });
      if (run.current === mine) ready();
    } catch (e) {
      say({ failed: e instanceof Error ? e.message : String(e) });
      look();
    } finally { if (run.current === mine) run.current = undefined; }
  }
  function cancel() {
    run.current?.stream?.close();
    run.current = undefined;
    setSetup({ stopped: true });
    look();
  }
  return { agents, setup, start, cancel };
}
