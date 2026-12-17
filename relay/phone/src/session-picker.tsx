// One modal per project action. Closing the modal cannot navigate the person away later.
import { useEffect, useRef, useState } from "preact/hooks";
import type { Controller, Project } from "./controller";
import { ago } from "./changes";
import { Icon, Spinner } from "./icons";
import { laneLink, type Choice, type Launch, type Recent } from "./sessions";

const PAGE = 5;
const MS = 1000;
type Mode = "New chat" | "History";
interface Props { project: Project; app: Controller; mode: Mode; close(): void }

function description(row: Recent) {
  const time = Date.parse(row.last_active ?? "");
  return [row.provider, row.wt || "Project", row.live && "Read only", Number.isFinite(time) && ago(time / MS)].filter(Boolean).join(" · ");
}

function ready(a: Choice) { return a.installed && a.signed_in !== false; }

/** Keep the trigger reachable even in a project with no open lanes. */
export function SessionActions({ app, project }: Pick<Props, "app" | "project">) {
  const [mode, choose] = useState<Mode>();
  return (
    <div class="session-actions">
      <button class="link" onClick={() => choose("History")}>History</button>
      <button class="link" onClick={() => choose("New chat")}>+ New</button>
      {mode && <Picker app={app} project={project} mode={mode} close={() => choose(undefined)} />}
    </div>
  );
}

function usePicker({ app, project, mode }: Props) {
  const actions = app.sessions(project.id);
  const [agents, choose] = useState<Choice[]>();
  const [history, list] = useState<Recent[]>();
  const [failed, fail] = useState("");
  const [busy, pending] = useState(false);
  const [attempt, retry] = useState(0);
  const request = useRef<Launch | undefined>(undefined);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    let valid = true;
    const load = mode === "History" ? actions.history().then((r) => valid && list(r)) : actions.agents().then((a) => valid && choose(a));
    void load.catch(() => valid && fail(mode === "History" ? "Couldn’t load History." : "Couldn’t load agents."));
    return () => { valid = false; active.current = false; };
  }, [mode, attempt]);
  const open = async (provider: string, row?: Recent) => {
    if (busy) return;
    pending(true);
    fail("");
    const old = request.current;
    const wt = row?.wt ?? undefined;
    if (!old || old.provider !== provider || old.session !== row?.id || old.wt !== wt) {
      request.current = { id: app.requestId(), provider, session: row?.id, wt };
    }
    try {
      const selected = request.current!;
      const lane = await actions.open(selected);
      if (active.current) location.hash = laneLink(project.id, lane, project.needs.includes(lane.id));
    } catch (why) {
      if (active.current) fail(why instanceof Error && why.message ? why.message : "Couldn’t open this chat.");
    } finally {
      if (active.current) pending(false);
    }
  };
  const again = () => {
    const last = request.current;
    if (!last) { fail(""); retry((n) => n + 1); return; }
    void open(last.provider, history?.find((r) => r.provider === last.provider && r.id === last.session && (r.wt ?? undefined) === last.wt));
  };
  return { agents, history, busy, failed, open, again, active };
}

function Picker(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [limit, more] = useState(PAGE);
  const [agent, pick] = useState<string>();
  const { agents, history, busy, failed, open, again, active } = usePicker(props);
  const selected = agent ?? agents?.find(ready)?.id;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const close = () => { active.current = false; dialog.current?.close(); props.close(); };
  return (
    <dialog class="session-picker" ref={dialog} aria-label={props.mode} onCancel={close}>
      <header><h2>{props.mode}</h2><button aria-label="Close" onClick={close}><Icon name="close" size={18} /></button></header>
      <p class="dim">{props.project.name}</p>
      {failed && <div class="read-error"><span role="alert">{failed}</span><button class="link" onClick={again}>Try again</button></div>}
      {((!failed && !history && !agents) || busy) && <p class="connecting pad" role="status"><Spinner />{busy ? "Opening on your computer…" : "Loading…"}</p>}
      {agents && <>
        <div class="agent-options">
          {agents.map((a) => <button key={a.id} disabled={!ready(a) || busy} aria-pressed={selected === a.id} onClick={() => pick(a.id)}>
            {a.name}{!ready(a) && <small>{a.installed ? "Sign in on computer" : "Not installed"}</small>}
          </button>)}
        </div>
        {!selected && <p class="dim">Set up an agent on your computer to start a chat.</p>}
        <button class="wide primary" disabled={!selected || busy} onClick={() => selected && void open(selected)}>Start chat</button>
      </>}
      {history?.length === 0 && <p class="dim pad">No recent sessions</p>}
      {history?.slice(0, limit).map((r) => <button class="session-row" key={JSON.stringify([r.provider, r.wt, r.id])} disabled={busy} onClick={() => void open(r.provider, r)}>
        <strong>{r.title || "Untitled session"}</strong><span>{description(r)}</span>
      </button>)}
      {history && history.length > limit && <button class="link" onClick={() => more(limit + PAGE)}>Show more</button>}
    </dialog>
  );
}
