// The first lane of a newly opened project: which agent runs it, and whether it is a chat or the
// agent's own terminal. Asked rather than assumed, and remembered as the next default.
import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { left, useSetup, type AgentState, type Setup } from "../start-setup";
import { AGENT_NAME, useStore, type Agent, type ChatInterface } from "../store";
import { signsInHere } from "../sign-in";
import { AgentMark } from "./AgentMark";
import { Banner, Dialog } from "./kit";

const KEY = "keel.start-choice";
const AGENTS: { id: Agent; note: string }[] = [
  { id: "claude", note: "Anthropic’s Claude Code" },
  { id: "codex", note: "OpenAI’s Codex CLI" },
  { id: "antigravity", note: "Google’s Antigravity" },
  { id: "opencode", note: "The open-source OpenCode" },
];
const SURFACES: { id: ChatInterface; label: string; note: string }[] = [
  { id: "chat", label: "Chat", note: "A conversation with each turn’s files, checks and cost." },
  { id: "terminal", label: "Terminal", note: "The agent’s own CLI, exactly as in your terminal." },
];

/// The last choice, or Claude in chat for a first project.
export function lastChoice(): { agent: Agent; surface: ChatInterface } {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { agent?: string; surface?: string } | null;
    const agent = AGENTS.find((a) => a.id === saved?.agent)?.id ?? "claude";
    const surface = SURFACES.find((x) => x.id === saved?.surface)?.id ?? "chat";
    return { agent, surface };
  } catch {
    return { agent: "claude", surface: "chat" };
  }
}

/** A card's second line: what this computer has of the agent, once that is known. */
function status(state: AgentState | undefined, agents: AgentState[] | null | undefined, note: string): string {
  if (agents === undefined) return "Checking…";
  const needs = left(state);
  if (needs === "install") return "Not installed";
  if (needs === "sign-in") return "Sign in needed";
  if (!needs) return note;
  return state?.can_sign_in ? "Ready" : "Installed";
}

function Agents({ value, choose, agents, disabled }: { value: Agent; choose: (a: Agent) => void; agents: AgentState[] | null | undefined; disabled: boolean }) {
  return <>
    <p className="start-label" id="start-agent">Agent</p>
    <div className="start-agents" role="radiogroup" aria-labelledby="start-agent">
      {AGENTS.map((a) => (
        <button key={a.id} role="radio" aria-checked={value === a.id} disabled={disabled} className="start-agent" onClick={() => choose(a.id)}>
          <AgentMark agent={a.id} size={18} />
          <span><strong>{AGENT_NAME[a.id]}</strong><small>{status(agents?.find((x) => x.id === a.id), agents, a.note)}</small></span>
        </button>
      ))}
    </div>
  </>;
}

/** What pressing Start will do first, or what it is doing. */
function Progress({ setup, needs, agent }: { setup: Setup; needs: ReturnType<typeof left>; agent: Agent }) {
  const name = AGENT_NAME[agent];
  if (setup.failed) return <Banner tone="error">{setup.failed}</Banner>;
  if (setup.doing) return <p className="start-note" role="status"><span className="busy-dot" aria-hidden /> {setup.doing}</p>;
  if (setup.stopped) return <p className="start-note" role="status">Setup stopped. What finished stays installed.</p>;
  if (needs !== "install") return null;
  const asks = signsInHere(agent) ? "then ask you to sign in" : "and you may be asked to sign in on your first message";
  return <p className="start-note">Oya Factory will set up {name} and anything it needs, {asks}.</p>;
}

/** The first button is the one Return presses. */
function Actions({ setup, needs, agent, on }: { setup: Setup; needs: ReturnType<typeof left>; agent: Agent; on: { start(): void; open(): void; cancel(): void; close(): void } }) {
  if (setup.doing) return <div className="actions">
    {setup.page && <button className="primary" onClick={() => void openUrl(setup.page!)}>Open the sign-in page</button>}
    <button onClick={on.cancel}>Cancel</button>
  </div>;
  const start = needs === "install" ? "Set up and start" : needs === "sign-in" ? "Sign in and start" : `Start with ${AGENT_NAME[agent]}`;
  return <div className="actions">
    <button className="primary" onClick={on.start}>{setup.failed ? "Retry" : setup.stopped ? "Continue setup" : start}</button>
    {setup.failed && <button onClick={on.open}>Open lane anyway</button>}
    <button onClick={on.close}>Not now</button>
  </div>;
}

/// Shown while `starting` names a project; Start makes its first lane, Not now leaves it empty.
export function StartProject() {
  const path = useStore((s) => s.starting);
  const name = useStore((s) => (s.starting ? s.projects[s.starting]?.name : undefined));
  const [choice, setChoice] = useState(lastChoice);
  const close = () => useStore.setState({ starting: undefined });
  const open = () => {
    try { localStorage.setItem(KEY, JSON.stringify(choice)); } catch { /* the choice still applies to this lane */ }
    const s = useStore.getState();
    close();
    if (path && s.projects[path]) s.select(s.newLane(path, false, choice.agent, choice.surface));
  };
  const { agents, setup, start, cancel } = useSetup(path, open);
  const body = useRef<HTMLDivElement>(null);
  // Pressing Start removes the button that had the focus, which would leave the dialog with it.
  useEffect(() => { if (document.activeElement === document.body) body.current?.querySelector<HTMLElement>(".actions button")?.focus(); }, [setup]);
  if (!path) return null;
  const needs = left(agents?.find((a) => a.id === choice.agent));
  const busy = !!setup.doing;
  return (
    <Dialog title={`Start ${name ?? "this project"}`} onClose={() => { if (!busy) close(); }}>
      <div className="start-project" ref={body}>
        <Agents value={choice.agent} choose={(agent) => setChoice((c) => ({ ...c, agent }))} agents={agents} disabled={busy} />
        {!busy && <>
          <p className="start-label" id="start-surface">Work in</p>
          <div className="segmented start-surface" role="radiogroup" aria-labelledby="start-surface">
            {SURFACES.map((x) => <button key={x.id} role="radio" aria-checked={choice.surface === x.id} onClick={() => setChoice((c) => ({ ...c, surface: x.id }))}>{x.label}</button>)}
          </div>
          <p className="start-note">{SURFACES.find((x) => x.id === choice.surface)?.note}</p>
        </>}
        <Progress setup={setup} needs={needs} agent={choice.agent} />
        <Actions setup={setup} needs={needs} agent={choice.agent} on={{ start: () => void start(choice.agent), open, cancel, close }} />
      </div>
    </Dialog>
  );
}
