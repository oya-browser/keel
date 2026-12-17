// Shared phone settings. The native app supplies its own push and subscription controls.
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Controller, State } from "./controller";
import { Icon } from "./icons";
import { ThisPhone } from "./voice";

/** Only the native entry can show a plan. Unknown fragments remain safe Home routes. */
export function surface(hash: string, nativePlan: boolean) {
  if (hash === "#settings") return "settings";
  if (nativePlan && hash === "#plan") return "plan";
  return "home";
}

/** Focus cancellation first and let Escape close the dialog without changing the pairing. */
function Forget({ app, active }: { app: Controller; active: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!active) dialog.current?.close(); }, [active]);
  const show = () => {
    dialog.current?.showModal();
    cancel.current?.focus();
  };
  const confirm = () => {
    if (!dialog.current?.open || !active || !app.checkPairing()) return;
    dialog.current.close();
    app.forget();
    location.hash = "";
    location.reload();
  };
  return <>
    <button class="forget" onClick={show}>Forget this computer</button>
    <dialog class="session-picker forget-dialog" ref={dialog} aria-labelledby="forget-title" aria-describedby="forget-info">
      <h2 id="forget-title">Forget this computer?</h2>
      <p id="forget-info">This removes drafts and queued messages from this phone. You’ll need to pair again.</p>
      <button class="wide" ref={cancel} onClick={() => dialog.current?.close()}>Cancel</button>
      <button class="wide danger" onClick={confirm}>Forget this computer</button>
    </dialog>
  </>;
}

/** Keep the native registration component mounted through navigation and offline recovery. */
export function Settings({ app, state, active, extras, demo, close }: {
  app: Controller; state: State; active: boolean; extras?: ComponentChildren; demo?: ComponentChildren; close(): void;
}) {
  const connected = state.status.kind === "online";
  const [asked, mark] = useState(false);
  useEffect(() => { if (!active) mark(false); }, [active]);
  function reconnect() {
    mark(true);
    app.retry();
    void app.refresh().finally(() => mark(false));
  }
  return (
    <main class="settings" hidden={!active}>
      <header class="settings-title glass">
        <button class="back" aria-label="Back to Home" onClick={close}><Icon name="back" size={23} /></button>
        <h1 tabIndex={-1}>Settings</h1>
      </header>
      <div class="prefs">
        <h2>Connection</h2>
        <section class="group" aria-label="Paired computer">
          <div class="group-row">
            <span class="tile"><Icon name="laptop" size={20} /></span>
            <p class="notice-text"><b>{state.name}</b><span role="status">{connected ? "Connected" : state.status.kind === "stopped" ? "Offline" : "Reconnecting…"}</span></p>
          </div>
          <button class="group-row action" disabled={asked} onClick={reconnect}>{asked ? "Reconnecting…" : "Reconnect"}</button>
        </section>
        <h2>This phone</h2>
        <ThisPhone />
        {extras}
        {demo || <Forget app={app} active={active} />}
      </div>
    </main>
  );
}
