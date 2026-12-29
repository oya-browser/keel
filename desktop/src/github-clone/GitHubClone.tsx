// A direct GitHub checkout stays available regardless of the account picker’s state.
import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { projectDestination } from "../project-creation";
import { Banner, Count } from "../ui/kit";
import { Icon } from "../ui/icons";
import { DEVICE_URL } from "./constants";
import { problems } from "./model";
import { RepoPicker } from "./RepoPicker";
import { useCheckout, type Checkout, type CheckoutProps } from "./use-checkout";
import "./clone.css";

/** Open only known setup pages. Leave a readable address if the system browser cannot open. */
function SetupLink({ url, children }: { url: string; children: string }) {
  const [fallback, setFallback] = useState(false);
  return <><button type="button" className="link" onClick={() => void openUrl(url).catch(() => setFallback(true))}>{children}</button>
    {fallback && <code className="project-location"> {url}</code>}</>;
}

/** Cloning by address: one line under the picker, for a repository that is not in the list. */
export function CloneForm({ state: s }: { state: Checkout }) {
  const invalid = s.problem === "invalid";
  return <form className="clone-by-url" onSubmit={(e) => { e.preventDefault(); s.submit(); }} noValidate>
    <h3 id="clone-url-title">Or clone by URL</h3>
    <div className="clone-url-row">
      <label className="repo-search"><Icon name="globe" size={15} />
        <input ref={s.field} className="clone-url" type="url" autoComplete="off" spellCheck={false} aria-labelledby="clone-url-title"
          placeholder="https://github.com/owner/repo" value={s.raw} disabled={!!s.busy}
          aria-invalid={invalid} aria-describedby="clone-help" onChange={(e) => s.edit(e.target.value)} />
      </label>
      <button className="primary" type="submit" disabled={s.disabled || !s.parent || !s.raw.trim()}>
        {s.busy ? s.doing ?? "Cloning…" : "Clone and open"}
      </button>
    </div>
    <p id="clone-help" className="repo-help">Paste a GitHub HTTPS URL. Public repositories need no account.</p>
    {s.parent && s.target && <p className="repo-help">Clone to <code className="project-location">{projectDestination(s.parent, s.target.name)}</code></p>}
    {s.problem && <div data-not-ours><Banner tone="error">{(s.problem === "missing-git" && s.why) || problems[s.problem]}</Banner></div>}
  </form>;
}

/** Not signed in: one card that says what signing in gives, and one button. */
export function SignIn({ state: s }: { state: Checkout }) {
  const busy = s.login === "busy";
  return <div className="repo-card repo-connect" data-not-ours>
    <span className="repo-tile"><Icon name="lock" size={18} /></span>
    {s.installing ? <><strong role="status">{s.installing}</strong><button type="button" onClick={s.cancel}>Cancel</button></>
      : busy ? <>
        <strong>{s.code ? "Finish in your browser" : "Starting GitHub sign-in…"}</strong>
        {s.code && <p>GitHub opened in your browser. Enter this code there:</p>}
        {s.code && <code className="device-code">{s.code}</code>}
        <div className="clone-actions"><SetupLink url={DEVICE_URL}>Open GitHub again</SetupLink><button type="button" onClick={s.cancel}>Cancel sign-in</button></div>
      </> : <>
        <strong>Connect GitHub to pick from your repositories</strong>
        <p>Sign in once and your own and your organisations’ repositories are listed here. Public repositories can be cloned by URL without it.</p>
        {s.login === "failed" && <Banner tone="warn">Couldn’t sign in. Try again or check your connection.</Banner>}
        <div className="clone-actions">
          <button className="primary" disabled={s.disabled} onClick={s.loginWithGitHub}>Sign in with GitHub</button>
          <button className="link" disabled={s.disabled} onClick={s.retry}>I’m already signed in</button>
        </div>
      </>}
  </div>;
}

function Picker({ state: s }: { state: Checkout }) {
  if (Array.isArray(s.picker)) return <RepoPicker repos={s.picker} state={s} />;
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
    {state.tools === null && <Banner>Couldn’t check Git or GitHub CLI. <button className="link" onClick={state.retry}>Check again</button></Banner>}
    <div className="repo-heading">
      <h3>Your repositories{Array.isArray(state.picker) && <> <Count n={state.picker.length} /></>}</h3>
      {Array.isArray(state.picker) && <button type="button" className="ghost repo-refresh" disabled={state.disabled} onClick={state.retry}><Icon name="rotate-cw" size={13} /> Refresh</button>}
    </div>
    <Picker state={state} />
    <CloneForm state={state} />
  </div>;
}
