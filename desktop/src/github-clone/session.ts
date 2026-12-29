// Each visit owns its scratch daemon. Cancelling a visit also retires callbacks already in flight.
import { get, url } from "../api";
import { projectScratch } from "../project-creation";
import { ensureTool } from "../tools";
import { open as openStream, type Stream } from "../streams";
import { SIGN_IN_TIMEOUT_MS } from "./constants";
import { pickerProblem, type Repo, type Tools } from "./model";

/** The list can fail or arrive late without blocking the local tool check or a pasted URL. */
export type Picker = Repo[] | ReturnType<typeof pickerProblem> | "loading";

/** Stop both reads on departure, even if the daemon hasn't finished starting yet. */
export function discover(tools: (value: Tools | null) => void, picker: (value: Picker) => void) {
  const owner = new AbortController();
  const { signal } = owner;
  let release: (() => void) | undefined;
  void projectScratch().then(({ ep, done }) => {
    if (signal.aborted) return done();
    release = done;
    const local = get<Tools>(ep, "/api/github/readiness", undefined, undefined, signal).then(
      (value) => { if (!signal.aborted) tools(value); },
      () => { if (!signal.aborted) tools(null); },
    );
    const list = get<Repo[]>(ep, "/api/github/repos", undefined, undefined, signal).then(
      (value) => { if (!signal.aborted) picker(value); },
      (error) => { if (!signal.aborted) picker(pickerProblem(error)); },
    );
    void Promise.all([local, list]).finally(() => { release?.(); release = undefined; });
  }, () => {
    if (!signal.aborted) { tools(null); picker("offline"); }
  });
  return () => { owner.abort(); release?.(); release = undefined; };
}

// Only the single-use device code belongs on screen, never terminal output, links or tokens.
// The CLI has worded this two ways: "First copy your one-time code: AB12-CD34", and since it started copying the
// code itself, "One-time code (AB12-CD34) copied to clipboard". The second matched nothing, so no code was shown.
const CODE = /^(?:!\s*)?(?:First copy your )?one-time code(?::\s*|\s*\()([A-Z0-9]{4}-[A-Z0-9]{4})(?:\) copied to clipboard)?$/i;

/** Installs the GitHub CLI first where there is none. A zero exit followed by a clean stream end triggers a fresh, authenticated repository read. */
export function signIn(showCode: (code: string) => void, installing: (what?: string) => void, finished: (ok: boolean) => void) {
  let active = true;
  let release: (() => void) | undefined;
  let stream: Stream | undefined;
  let success = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function finish(ok?: boolean) {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    stream?.close();
    release?.();
    if (ok !== undefined) finished(ok);
  }
  void projectScratch().then(async ({ ep, done }) => {
    if (!active) return done();
    release = done;
    await ensureTool(ep, "gh", (what) => { if (active) installing(what); }, (s) => { stream = s; });
    if (!active) return;
    timer = setTimeout(() => finish(false), SIGN_IN_TIMEOUT_MS);
    stream = openStream(url(ep, "/api/cli/login", { id: "gh" }), ep.token, (events) => {
      for (const { event, data } of events) {
        if (!active) return;
        if (event === "fatal") return finish(false);
        if (event === "done") success = data === "0";
        if (event === "line" && typeof data === "string") {
          const code = CODE.exec(data.trim())?.[1];
          if (code) showCode(code);
        }
      }
    }, (error) => finish(success && !error));
  }).catch(() => finish(false));
  return () => finish();
}
