// A direct GitHub checkout stays available regardless of the account picker’s state.
import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { projectDestination } from "../project-creation";
import { Banner } from "../ui/kit";
import { CLI_URL, DEVICE_URL, GIT_URL, PICKER_LIMIT } from "./constants";
import { problems, type Repo } from "./model";
import { useCheckout, type Checkout, type CheckoutProps } from "./use-checkout";
import "./clone.css";

/** Open only known setup pages. Leave a readable address if the system browser cannot open. */
function SetupLink({ url, children }: { url: string; children: string }) {
  const [fallback, setFallback] = useState(false);
  return <><button type="button" className="link" onClick={() => void openUrl(url).catch(() => setFallback(true))}>{children}</button>
    {fallback && <code className="project-location"> {url}</code>}</>;
}

function GitHelp({ platform }: { platform?: string }) {
  if (platform === "macos") return <>In Terminal, run <code className="project-location">xcode-select --install</code> and install the Command Line Tools.</>;
  if (platform === "windows") return <><SetupLink url={GIT_URL + "/win"}>Get Git for Windows</SetupLink>, then check again.</>;
  if (platform === "linux") return <>Install Git with your <SetupLink url={GIT_URL + "/linux"}>Linux package manager</SetupLink>.</>;
  return <SetupLink url={GIT_URL}>Get Git</SetupLink>;
}

function CloneForm({ state: s }: { state: Checkout }) {
  const invalid = s.problem === "invalid";
  return <form onSubmit={(e) => { e.preventDefault(); s.submit(); }} noValidate>
    <label className="field">GitHub repository URL
      <input ref={s.field} autoFocus className="clone-url" type="url" autoComplete="off" spellCheck={false}
        placeholder="https://github.com/owner/repo" value={s.raw} disabled={!!s.busy}
        aria-invalid={invalid} aria-describedby="clone-help" onChange={(e) => s.edit(e.target.value)} />
    </label>
    <p id="clone-help">Paste a GitHub HTTPS URL. Public repositories need only Git.</p>
    {s.parent && s.target && <p>Clone to <code className="project-location">{projectDestination(s.parent, s.target.name)}</code></p>}
    {s.problem && s.problem !== "missing-git" && <div data-not-ours><Banner tone="error">{problems[s.problem]}</Banner></div>}
    {s.needsGit ? <div data-not-ours>
      <Banner tone="warn">{problems["missing-git"]} <GitHelp platform={s.tools?.platform} /></Banner>
      <button type="button" className="primary" disabled={s.disabled} onClick={s.retry}>Check again</button>
    </div> : <button className="primary" type="submit" disabled={s.disabled || !s.parent || !s.raw.trim()}>
      {s.busy ? "Cloning…" : "Clone and open"}
    </button>}
  </form>;
}

function SignIn({ state: s }: { state: Checkout }) {
  if (s.login === "busy") return <div data-not-ours>
    <Banner>Finish signing in to GitHub in your browser.{s.code && <> Enter code <code className="device-code">{s.code}</code>.</>}</Banner>
    <div className="clone-actions">
      <SetupLink url={DEVICE_URL}>Open GitHub</SetupLink>
      <button type="button" onClick={s.cancel}>Cancel sign-in</button>
    </div>
  </div>;
  return <div data-not-ours>
    {s.login === "failed" && <Banner tone="warn">Couldn’t sign in. Try again or check your connection.</Banner>}
    <div className="clone-actions">
      {s.tools?.gh ? <button disabled={s.disabled} onClick={s.loginWithGitHub}>Sign in with GitHub CLI</button> :
        s.tools && <span><SetupLink url={CLI_URL}>Install GitHub CLI</SetupLink> to browse your repositories.</span>}
      <button className="link" disabled={s.disabled} onClick={s.retry}>Refresh repositories</button>
    </div>
  </div>;
}

function RepositoryList({ repos, state: s, filter, setFilter }: {
  repos: Repo[]; state: Checkout; filter: string; setFilter: (text: string) => void;
}) {
  const matches = repos.filter((r) => r.full_name.toLowerCase().includes(filter.toLowerCase())).slice(0, PICKER_LIMIT);
  return <>
    <div className="clone-actions">
      <input className="field" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter repositories" />
      <button className="link" disabled={s.disabled} onClick={s.retry}>Refresh repositories</button>
    </div>
    {!matches.length && <p>{repos.length ? "No matching repositories." : "No repositories found for this account."}</p>}
    <div className="repos">
      {matches.map((r) => <button key={r.full_name} className="lane" title={r.description ?? undefined}
        disabled={s.disabled || !s.parent} onClick={() => s.submit(r)}>
        <span className="lane-title">{r.full_name}</span>
        <span className="muted small">{s.busy === r.clone_url ? "Cloning…" : r.private ? "Private" : ""}</span>
      </button>)}
    </div>
  </>;
}

function Picker({ state: s }: { state: Checkout }) {
  const [filter, setFilter] = useState("");
  if (Array.isArray(s.picker)) return <RepositoryList repos={s.picker} state={s} filter={filter} setFilter={setFilter} />;
  if (s.picker === "loading" || (s.picker === "sign-in" && s.tools === undefined)) return <Banner>Reading your repositories…</Banner>;
  if (s.picker === "sign-in") return <SignIn state={s} />;
  return <div data-not-ours>
    <Banner tone="warn">{s.picker === "denied" ? "Check your GitHub account’s access to these repositories." : "Couldn’t reach GitHub."}</Banner>
    <button disabled={s.disabled} onClick={s.retry}>Retry</button>
  </div>;
}

/** Keep the draft across tab changes while disposing account lookups and sign-in on departure. */
export function GitHubClone(props: CheckoutProps) {
  const state = useCheckout(props);
  if (!props.active) return null;
  return <div className="github-clone">
    <CloneForm state={state} />
    {state.tools === null && <Banner>Couldn’t check Git or GitHub CLI. <button className="link" onClick={state.retry}>Check again</button></Banner>}
    <h3>Your repositories</h3>
    <Picker state={state} />
  </div>;
}
