// The pasted link remains local while independent account checks and browser sign-in come and go.
import { useEffect, useRef, useState, type RefObject } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { postOnce } from "../api";
import { DEVICE_URL } from "./constants";
import { MissingGit } from "../tools";
import type { Made, useProjectCreation } from "../project-creation";
import { cloneProblem, repository, type Repo, type Tools } from "./model";
import { discover, signIn, type Picker } from "./session";

/** The parent owns the chosen folder and any checkout that still needs to open. */
export interface CheckoutProps {
  active: boolean;
  creation: ReturnType<typeof useProjectCreation>;
  location: RefObject<HTMLButtonElement | null>;
}

function useAccess(active: boolean, signedIn: () => void) {
  const [tools, setTools] = useState<Tools | null>();
  const [picker, setPicker] = useState<Picker>("loading");
  const [revision, setRevision] = useState(0);
  const [login, setLogin] = useState<"idle" | "busy" | "failed">("idle");
  const [code, setCode] = useState("");
  const [installing, setInstalling] = useState<string>();
  const cancelLogin = useRef<(() => void) | undefined>(undefined);

  function cancel() {
    cancelLogin.current?.();
    cancelLogin.current = undefined;
    setCode("");
    setInstalling(undefined);
    setLogin("idle");
  }
  useEffect(() => {
    if (!active) { cancel(); return; }
    setTools(undefined);
    setPicker("loading");
    return discover(setTools, setPicker);
  }, [active, revision]);
  useEffect(() => () => cancelLogin.current?.(), []);

  function refresh() {
    cancel();
    setRevision((n) => n + 1);
  }
  function loginWithGitHub() {
    if (cancelLogin.current) return;
    setLogin("busy");
    // One click: the page that asks for the code opens by itself as soon as there is a code to enter. Without a
    // terminal the CLI only prints the address, so the person had to find and press a second button.
    let opened = false;
    const show = (code: string) => { setCode(code); if (!opened) { opened = true; void openUrl(DEVICE_URL).catch(() => {}); } };
    cancelLogin.current = signIn(show, setInstalling, (ok) => {
      cancelLogin.current = undefined;
      setInstalling(undefined);
      setCode("");
      if (ok) { signedIn(); refresh(); }
      else setLogin("failed");
    });
  }
  return { tools, picker, refresh, login, loginWithGitHub, code, installing, cancel };
}

/** Both entry points use the same validation and one creation operation. A failed open is
 * handled by the parent, so another submission cannot clone the repository again. */
export function useCheckout({ active, creation, location }: CheckoutProps) {
  const [raw, setRaw] = useState("");
  const [problem, setProblem] = useState<ReturnType<typeof cloneProblem>>();
  const access = useAccess(active, () => setProblem((p) => p === "denied" ? undefined : p));
  const field = useRef<HTMLInputElement>(null);
  const { parent, busy, doing, run } = creation;
  const [why, setWhy] = useState("");
  const disabled = !!busy || access.login === "busy";
  useEffect(() => { setProblem(undefined); }, [parent]);
  // Focus after the pending operation releases its disabled controls.
  useEffect(() => {
    if (!active || busy || !problem) return;
    const folder = problem === "exists" || problem === "location" || problem === "partial";
    (folder ? location : field).current?.focus();
  }, [active, busy, location, problem]);
  function edit(value: string) {
    setRaw(value);
    setProblem(undefined);
  }
  function retry() {
    setProblem(undefined);
    access.refresh();
  }
  function submit(row?: Repo) {
    if (disabled || !parent) return;
    const target = repository(row?.clone_url ?? raw, row?.name);
    if (!target) return setProblem("invalid");
    if (row) edit(target.clone_url);
    setProblem(undefined);
    void run(target.clone_url, (ep, operation) => postOnce<Made>(ep, "/api/github/clone", { ...target, parent }, operation),
      (e) => { setWhy(e instanceof MissingGit ? e.message : ""); setProblem(cloneProblem(e)); });
  }
  return { ...access, raw, edit, field, problem, target: repository(raw), why, retry, disabled, submit, busy, doing, parent };
}

/** Keep component props tied to the controller as setup states change. */
export type Checkout = ReturnType<typeof useCheckout>;
