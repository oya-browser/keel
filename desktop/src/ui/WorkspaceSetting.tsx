// Settings › Default workspace: where new projects and clones go.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Banner } from "./kit";

export function WorkspaceSetting() {
  const [path, setPath] = useState<string>();
  const [error, setError] = useState<string>();
  const read = (asked: Promise<string>) => asked.then((p) => { setPath(p); setError(undefined); }, (e) => setError(String(e)));
  useEffect(() => { void read(invoke<string>("projects_dir")); }, []);
  async function change() {
    const dir = await open({ directory: true, title: "Choose your default workspace" });
    if (typeof dir === "string") await read(invoke<string>("set_projects_dir", { path: dir }));
  }
  return <section className="settings-section">
    <h2>Default workspace</h2>
    <p><code className="project-location">{path ?? "Finding it…"}</code></p>
    <p className="muted">New projects and clones go here. Existing projects stay where they are.</p>
    {error && <Banner tone="error">{error}</Banner>}
    <div className="actions">
      <button onClick={() => void change()}>Change…</button>
      <button onClick={() => void read(invoke<string>("set_projects_dir", { path: null }))}>Use the standard folder</button>
    </div>
  </section>;
}
