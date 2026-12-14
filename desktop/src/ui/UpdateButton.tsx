// The update offer: a dialog in the middle of the window when a new version has downloaded, the
// way a Mac app says it — Install and Relaunch, Remind Me Later, Skip This Version — and the small
// status-bar button for whenever the person wants it after saying later or skip. The dialog used
// to be the button alone, and a faint word in the corner was an update nobody saw.
import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DOWNLOAD_PAGE, offers, restart, SKIP, skipped, useUpdate } from "../update";
import { useStore } from "../store";
import { Dialog } from "./kit";

let dismissedThisLaunch = false;

export function UpdateButton() {
  const u = useUpdate();
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  if (u.state === "failed" && u.why.startsWith("The update could not install"))
    return (
      <button className="bad" onClick={() => useStore.setState({ settings: true })} title={u.why}>
        Update failed — see Settings
      </button>
    );
  if (u.state === "installing") return <button className="update" disabled aria-live="polite">Installing…</button>;
  if (u.state === "available")
    return (
      <button className="update" onClick={() => void openUrl(DOWNLOAD_PAGE)} title={`Oya Factory ${u.version} is out. This copy was installed from a system package, so it can't update itself. Download the new package to update.`}>
        Update available
      </button>
    );
  if (u.state !== "ready") return null;
  const shown = open ?? offers(u.version, skipped(), dismissedThisLaunch);
  const close = () => ((dismissedThisLaunch = true), setOpen(false));
  return (
    <>
      <button className="update" onClick={() => setOpen(true)} title={`Oya Factory ${u.version} is downloaded`}>
        Update now
      </button>
      {shown && <UpdatePrompt version={u.version} notes={u.notes} onLater={close} onSkip={() => {
        try {
          localStorage.setItem(SKIP, u.version);
        } catch {
          /* skipped for this launch at least */
        }
        close();
      }} />}
    </>
  );
}

/// The dialog itself: what is new, what a restart stops, and the three answers.
function UpdatePrompt({ version, notes, onLater, onSkip }: { version: string; notes?: string; onLater: () => void; onSkip: () => void }) {
  const running = useStore((s) => Object.values(s.lanes).filter((l) => l.running).length);
  return (
    <Dialog title="A new version of Oya Factory is available" onClose={onLater}>
      <div className="update-prompt">
        <p>
          Oya Factory {version} is downloaded and ready to install.
          {running > 0 && ` ${running} lane${running === 1 ? " is" : "s are"} running a turn, and relaunching stops ${running === 1 ? "it" : "them"}; the conversations resume from History.`}
        </p>
        {notes?.trim() && <pre className="update-notes">{notes.trim()}</pre>}
        <div className="actions">
          <button className="primary" onClick={() => void restart()}>
            Install and Relaunch
          </button>
          <button onClick={onLater}>Remind Me Later</button>
          <button className="update-skip" onClick={onSkip}>
            Skip This Version
          </button>
        </div>
      </div>
    </Dialog>
  );
}
