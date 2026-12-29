// New projects start Empty with an optional name and the shared, visible workspace destination.
import { UpdateButton } from "./UpdateButton";
import { useEffect, useRef, useState } from "react";
import { useProjectCreation, projectDestination, projectName, type Made } from "../project-creation";
import { open } from "@tauri-apps/plugin-dialog";
import { post } from "../api";
import { GitHubClone } from "../github-clone";
import { useStore } from "../store";
import { Tabs } from "./kit";
import { Icon } from "./icons";
import { InheritsTrust } from "./InheritsTrust";

const TEMPLATES = [
  { id: "empty", icon: "file", label: "Empty", detail: "A Git repository with Oya Factory’s agent team and checklist." },
  { id: "app", icon: "globe", label: "Cloudflare app", detail: "Next.js frontend and Hono API, each a Worker, joined by a service binding." },
  { id: "stack", icon: "terminal", label: "Container stack", detail: "Next.js and Hono on Node, Postgres and Redis, kustomize for dev and prod." },
] as const;

/** Keep destination and open recovery shared between templates and GitHub checkouts. */
export function NewProject() {
  const [mode, setMode] = useState<"template" | "clone">(() => (useStore.getState().creating === "clone" ? "clone" : "template"));
  const creation = useProjectCreation();
  const { parent, setParent, busy, doing, error, setError, created, run, reopen, resetOperation } = creation;
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<(typeof TEMPLATES)[number]["id"]>("empty");
  const location = useRef<HTMLButtonElement>(null);
  const close = () => useStore.setState({ creating: false });
  // Asked again while open (the palette's Clone from GitHub…): follow it, unless a run is under way.
  const asked = useStore((s) => s.creating);
  useEffect(() => { if (asked && !busy && !created) setMode(asked); }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps

  async function pick() {
    const dir = await open({ directory: true, title: "Where the project goes" });
    if (typeof dir === "string") { setParent(dir); setError(undefined); resetOperation(); }
  }

  const valid = !name.trim() || /^[a-z0-9][a-z0-9-]{0,40}$/.test(name.trim());

  return (
    <div className="settings">
      <header className="lane-header">
        <div className="lane-heading">
          <span className="lane-name">New project</span>
          <span className="muted small">Start from a template or clone a repository from GitHub</span>
        </div>
        <UpdateButton />
        <button onClick={close}>Cancel</button>
      </header>
      <div className="settings-body">
        <Tabs
          tabs={[
            { id: "template", label: <><Icon name="file" size={15} /> From a template</> },
            { id: "clone", label: <><Icon name="branch" size={15} /> Clone from GitHub</> },
          ]}
          className="project-tabs"
          value={mode}
          onChange={(value) => { if (!busy && !created) { setMode(value); if (parent) setError(undefined); } }}
        />
        <section className="settings-section">
          <div className="project-where">
            <Icon name="folder" size={16} />
            <span className="project-where-text"><span className="small muted">Projects are saved in</span><code className="project-location">{parent ?? "Finding your Oya Factory projects folder…"}</code></span>
            <button ref={location} disabled={!!busy || !!created} onClick={pick}>Change…</button>
          </div>
          {!created && <InheritsTrust folder={parent} />}
          {error && !created && <div className="error" role="alert">{error}</div>}
          {created ? <>
            <p>{mode === "clone" ? "Cloned to" : "Project created at"} <code className="project-location">{created}</code>.</p>
            {error && <div className="error" role="alert">{error}</div>}
            <button className="primary" disabled={!!busy} onClick={() => void reopen()}>Open project</button>
          </> : mode === "template" && (
            <>
              <h3 className="project-step">Start from</h3>
              <div className="templates">
                {TEMPLATES.map((t) => (
                  <button key={t.id} className={`template ${template === t.id ? "active" : ""}`} aria-pressed={template === t.id} disabled={!!busy} onClick={() => { setTemplate(t.id); resetOperation(); }}>
                    <span className="template-head"><span className="template-tile"><Icon name={t.icon} size={16} /></span>{template === t.id && <Icon name="check-circle" size={16} className="template-picked" />}</span>
                    <strong>{t.label}</strong>
                    <span className="small muted">{t.detail}</span>
                  </button>
                ))}
              </div>
              <label className="field project-name">
                <span>Name <span className="muted">· optional</span></span>
                <input value={name} disabled={!!busy} onChange={(e) => { setName(projectName(e.target.value)); resetOperation(); }} placeholder="my-app" aria-describedby="project-name-help" aria-invalid={!!name.trim() && !valid} />
              </label>
              {name.trim() && !valid
                ? <div id="project-name-help" className="small error" data-not-ours>Use lowercase letters, digits and hyphens, up to 41 characters.</div>
                : <p id="project-name-help" className="small muted project-location">{name.trim() ? <>Creates <code>{projectDestination(parent ?? "", name)}</code></> : "Leave it blank and a name is picked for you. Spaces become hyphens."}</p>}
              <button
                className="primary"
                disabled={!valid || !parent || !!busy}
                onClick={() => run("create", (ep, operation) => post<Made>(ep, "/api/project/new", { name: name.trim(), parent, template, operation }))}
              >
                {busy === "create" ? doing ?? "Creating project…" : "Create project"}
              </button>
            </>
          )}
          {!created && <GitHubClone active={mode === "clone"} creation={creation} location={location} />}
        </section>
      </div>
    </div>
  );
}
