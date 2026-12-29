// New-project effects retain successful creation separately from opening and release scratch daemons.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { type Endpoint, isRejected } from "./api";
import { useStore } from "./store";
import { ensureTool, MissingGit } from "./tools";

/** Temporary daemons exist only for the operation; late completion still releases them. */
export async function projectScratch(): Promise<{ ep: Endpoint; done: () => void }> {
  const dir = await invoke<string>("scratch_dir");
  const done = () => { void invoke("close_project", { path: dir }).catch(() => {}); };
  try {
    return { ep: await invoke<Endpoint>("open_project", { path: dir }), done };
  } catch (error) {
    done();
    throw error;
  }
}
/** Only the actual destination returned by the daemon is safe to reopen after a failed handoff. */
export type Made = { path: string };
type Creation = (ep: Endpoint, operation: string) => Promise<Made>;
type Rejected = (error: unknown) => void;
interface Progress {
  active: () => boolean;
  setBusy: (what?: string) => void;
  /** What the operation waits on first, in words: "Installing Git…". */
  setDoing: (what?: string) => void;
  setError: (message?: string) => void;
  setCreated: (path: string) => void;
}

/** Reserve synchronously before React can render a second submit. Once creation succeeds,
 * subsequent attempts can only open the existing folder, even after a failed handoff. */
export function projectActions({ active, setBusy, setDoing, setCreated, setError }: Progress) {
  let pending = false;
  let created: string | undefined;
  // A transport error may have lost a successful reply. Reuse its key for the same
  // repository, even if the user tries a different URL before returning to this one.
  const attempts = new Map<string, string>();
  async function open(path: string) {
    try {
      await invoke<Endpoint>("open_project", { path });
      if (!active()) { void invoke("close_project", { path }).catch(() => {}); return; }
      await useStore.getState().openProject(path);
      if (active()) useStore.setState({ creating: false });
    } catch { if (active()) setError("Couldn’t open project."); }
  }
  async function run(what: string, make: Creation, rejected?: Rejected, parent?: string) {
    if (!active() || pending || created) return;
    const request = what === "create" ? what : JSON.stringify([parent, what]);
    pending = true;
    setBusy(what); setError(undefined);
    let done = () => {};
    try {
      const scratch = await projectScratch(); done = scratch.done;
      if (!active()) return;
      // A new project is made without Git when it cannot be had, and gets its repository later.
      await ensureTool(scratch.ep, "git", (what) => { if (active()) setDoing(what); })
        .catch((e) => { if (what !== "create") throw new MissingGit(String((e as Error).message)); });
      if (!active()) return;
      const operation = attempts.get(request) ?? crypto.randomUUID();
      attempts.set(request, operation);
      const { path } = await make(scratch.ep, operation);
      if (!active()) return;
      created = path;
      setCreated(path);
      await open(path);
    } catch (e) {
      if (active()) {
        if (rejected) {
          if (isRejected(e)) attempts.delete(request);
          rejected(e);
        } else setError(String(e));
      }
    } finally { done(); pending = false; if (active()) setBusy(undefined); }
  }
  async function reopen() {
    if (!active() || !created || pending) return;
    pending = true;
    setBusy("open"); setError(undefined);
    try { await open(created); }
    finally { pending = false; if (active()) setBusy(undefined); }
  }
  // A template edit cannot invalidate a lost checkout reply for an unchanged URL and folder.
  return { run, reopen, resetOperation: () => { attempts.delete("create"); } };
}

/** The template and checkout tabs share one destination, operation and folder handoff. */
export function useProjectCreation() {
  const [parent, setParent] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [doing, setDoing] = useState<string>();
  const [error, setError] = useState<string>();
  const [created, setCreated] = useState<string>();
  const alive = useRef(true);
  const [actions] = useState(() => projectActions({ active: () => alive.current, setBusy, setDoing, setCreated, setError }));
  useEffect(() => {
    alive.current = true;
    void invoke<string>("projects_dir").then(
      (path) => { if (alive.current) setParent((current) => current ?? path); },
      () => { if (alive.current) setError("Couldn’t access the Oya Factory projects folder. Choose another location."); },
    );
    return () => { alive.current = false; };
  }, []);
  async function run(what: string, act: Creation, rejected?: Rejected) {
    if (parent) await actions.run(what, act, rejected, parent);
  }
  return { parent, setParent, busy, doing, error, setError, created, run, reopen: actions.reopen, resetOperation: actions.resetOperation };
}

/** Preview the effective path using the resolved platform’s separators without reserving a name. */
/** What is typed, as a name the daemon takes: it becomes the folder and the package name, so it is
 * lower case and a space or an underscore is a hyphen. Without this, "my app" was simply refused. */
export const projectName = (typed: string): string => typed.toLowerCase().replace(/[\s_]+/g, "-");
export function projectDestination(parent: string, name: string): string {
  const separator = parent.includes("\\") ? "\\" : "/";
  return `${parent.replace(/[\\/]$/, "")}${separator}${name.trim()}`;
}
