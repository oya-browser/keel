// Existing connection and update controls stay mounted while Settings navigation moves.
import { useCallback, useEffect, useRef, useState } from "react";
import { get, url, type Endpoint } from "../api";
import { open as openStream } from "../streams";
import { openUrl } from "@tauri-apps/plugin-opener";
import { check, DOWNLOAD_PAGE, useUpdate } from "../update";

/** One coding agent as `GET /api/coding-agents` reports it. */
export interface AgentStatus {
  id: string;
  name: string;
  installed: boolean;
  version?: string | null;
  /** `null` where the agent has no command that says: it signs in the first time a lane starts it. */
  signed_in?: boolean | null;
  account?: string | null;
  plan?: string | null;
  can_sign_in: boolean;
}

/** Whether an agent is ready to run a lane: installed, and signed in where that can be known. */
const connected = (a: AgentStatus) => a.installed && a.signed_in !== false;

/** Connected agents first, each group in the daemon's order. */
export const agentOrder = (agents: AgentStatus[]) => [...agents.filter(connected), ...agents.filter((a) => !connected(a))];

/** Every coding agent a lane can start: the connected ones say who they are, and the rest offer
 *  Connect, which installs the agent and then starts its own sign-in where it has one. */
export function AgentsSection({ ep }: { ep: Endpoint }) {
  const [agents, setAgents] = useState<AgentStatus[]>();
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState<string>();
  // The running install or sign-in. Closed by Cancel and by leaving the page: a sign-in waits on
  // the browser for as long as it takes, and closing the stream is what ends the process behind it.
  const stream = useRef<{ close(): void }>(undefined);
  const read = useCallback(() => get<AgentStatus[]>(ep, "/api/coding-agents").then((a) => { setAgents(a); return a; }, () => undefined), [ep]);
  useEffect(() => {
    void read();
    return () => stream.current?.close();
  }, [read]);
  function cancel() {
    stream.current?.close();
    stream.current = undefined;
    setBusy(undefined);
    void read();
  }
  function run(agent: AgentStatus, step: "install" | "login") {
    setBusy(agent.id);
    if (step === "install") setLog([]);
    stream.current = openStream(
      url(ep, `/api/coding-agents/${step}`, { id: agent.id }),
      ep.token,
      (events) => {
        const lines = events.filter((e) => e.event === "line" || e.event === "fatal").map((e) => String(e.data));
        if (lines.length) setLog((l) => [...l, ...lines].slice(-200));
      },
      () => {
        stream.current = undefined;
        void read().then((all) => {
          const now = all?.find((a) => a.id === agent.id);
          // Installed and not yet signed in: carry straight on into its sign-in.
          if (step === "install" && now?.installed && now.signed_in === false && now.can_sign_in) run(now, "login");
          else setBusy(undefined);
        });
      },
      // The install runs a downloaded script, so its route takes POST only.
      step === "install" ? "POST" : "GET",
    );
  }
  if (!agents) return <section className="settings-section agents-section"><h3>Coding agents</h3><p className="muted">Checking…</p></section>;
  const ordered = agentOrder(agents);
  return (
    <section className="settings-section agents-section">
      <h3>Coding agents</h3>
      <ul className="agent-rows">
        {ordered.map((a) => <AgentRow key={a.id} agent={a} busy={busy === a.id} disabled={!!busy} connect={() => run(a, a.installed ? "login" : "install")} />)}
      </ul>
      {busy && <button className="link small" onClick={cancel}>Cancel</button>}
      {log.length > 0 && <Log lines={log} />}
    </section>
  );
}

/** One agent: what it is connected as, or a Connect button. */
function AgentRow({ agent: a, busy, disabled, connect }: { agent: AgentStatus; busy: boolean; disabled: boolean; connect: () => void }) {
  const detail = !a.installed ? "Not installed"
    : a.signed_in === false ? `${a.version ?? "Installed"} · not signed in`
    : [a.version, a.signed_in ? `signed in${a.account ? ` as ${a.account}` : ""}` : "signs in the first time a lane starts it", a.plan].filter(Boolean).join(" · ");
  const offer = !a.installed || (a.signed_in === false && a.can_sign_in);
  return <li className="agent-row">
    <span className={`agent-dot${connected(a) ? " on" : ""}`} aria-hidden />
    <span className="agent-name">{a.name}</span>
    <span className="agent-detail muted">{detail}</span>
    {offer && <button className="primary" disabled={disabled} onClick={connect}>{busy ? (a.installed ? "Waiting for the browser…" : "Installing…") : "Connect"}</button>}
  </li>;
}

/// Output with its links clickable: a login prints the URL to finish it at.
function Log({ lines }: { lines: string[] }) {
  return (
    <pre className="code">
      {lines.map((l, i) => (
        <div key={i}>
          {l.split(/(https?:\/\/\S+)/).map((part, j) =>
            /^https?:\/\//.test(part) ? (
              <a key={j} href={part}>
                {part}
              </a>
            ) : (
              part
            ),
          )}
        </div>
      ))}
    </pre>
  );
}

/// Which version this is, and whether a newer one exists — asked on demand as well as on the
/// six-hourly check.
export function UpdatesSection() {
  const u = useUpdate();
  const [version, setVersion] = useState<string>();
  useEffect(() => {
    void import("@tauri-apps/api/app").then((a) => a.getVersion()).then(setVersion, () => undefined);
  }, []);
  const said =
    u.state === "checking"
      ? "Checking…"
      : u.state === "current"
        ? "This is the latest version."
        : u.state === "available"
          ? `Oya Factory ${u.version} is out. This copy was installed from a system package, so download the new package to update.`
        : u.state === "downloading"
          ? `Downloading ${u.version}…`
          : u.state === "ready"
            ? `Oya Factory ${u.version} is downloaded — choose Update now in the header to install it.`
            : u.state === "installing"
              ? `Installing Oya Factory ${u.version}…`
            : u.state === "failed"
              ? `Could not check: ${u.why}`
              : import.meta.env.DEV
                ? "A development build does not update itself."
                : "";
  return (
    <section className="settings-section">
      <h2>Updates</h2>
      <p className="small muted">
        Oya Factory {version ?? "…"} · checks for a new version at launch and every six hours{u.state === "available" ? "." : ", downloads it in the background, and installs it when you restart."}
      </p>
      <div className="form-row">
        <button onClick={() => void check()} disabled={u.state === "checking" || u.state === "downloading" || u.state === "ready" || u.state === "installing"}>
          Check for updates
        </button>
        {said && <span className="small faint">{said}</span>}
        {u.state === "available" && <button onClick={() => void openUrl(DOWNLOAD_PAGE)}>Open the download page</button>}
      </div>
    </section>
  );
}
