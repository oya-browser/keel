// The update offer: a dialog in the middle of the window when a new version has downloaded, the
// way a Mac app says it — Install and Relaunch, Remind Me Later, Skip This Version — and the small
// status-bar button for whenever the person wants it after saying later or skip. The dialog used
// to be the button alone, and a faint word in the corner was an update nobody saw.
import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DOWNLOAD_PAGE, installWhenIdle, offers, restart, skipped, skipVersion, stopWaiting, useUpdate } from "../update";
import { useStore } from "../store";
import { working } from "../activity";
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
        {u.waiting ? "Updates when lanes finish" : "Update now"}
      </button>
      {shown && <UpdatePrompt version={u.version} notes={u.notes} waiting={!!u.waiting} onLater={close} onSkip={() => {
        skipVersion(u.version);
        close();
      }} />}
    </>
  );
}

/** How many lanes a relaunch would interrupt right now. */
const busyLanes = () => Object.values(useStore.getState().lanes).filter(working).length;

/** Older manifests contain only a placeholder. Keep their link pinned to the downloaded
 *  version, and treat all text from the feed as plain text. */
function ReleaseNotes({ version, notes }: { version: string; notes?: string }) {
  const text = notes?.trim();
  if (!text || text === "See the release on GitHub.") {
    const tag = `v${version}`;
    return <a href={`https://github.com/oya-browser/keel-releases/releases/tag/${encodeURIComponent(tag)}`}>View release {tag} on GitHub</a>;
  }
  const changes = text.split(/\r?\n/).filter((line) => line.trim());
  return <section className="update-notes" aria-label="What’s new" tabIndex={0}>
    <h3>What’s new</h3>
    {changes.every((line) => /^[•-]\s+/.test(line))
      ? <ul>{changes.map((line, index) => <li key={index}>{line.replace(/^[•-]\s+/, "")}</li>)}</ul>
      : <div>{text}</div>}
  </section>;
}

/// The dialog itself: what is new, what a relaunch would stop, and the answers. With a lane
/// working, the first answer waits for it: an update is never a reason to lose a turn.
function UpdatePrompt({ version, notes, waiting, onLater, onSkip }: { version: string; notes?: string; waiting: boolean; onLater: () => void; onSkip: () => void }) {
  const busy = useStore((s) => Object.values(s.lanes).filter(working).length);
  const lanes = `${busy} lane${busy === 1 ? "" : "s"}`;
  const wait = () => (installWhenIdle(busyLanes, useStore.subscribe), onLater());
  return (
    <Dialog title={`Oya Factory ${version} is ready to install`} onClose={onLater}>
      <div className="update-prompt">
        {waiting && <p>Oya Factory will relaunch automatically once every lane is idle.</p>}
        {busy > 0 && <p>{lanes} {busy === 1 ? "is" : "are"} working. Relaunching now stops active turns, checks and background commands. Your conversations will reopen, but interrupted work won’t resume.</p>}
        <ReleaseNotes version={version} notes={notes} />
        <div className="actions">
          {waiting ? <button onClick={() => (stopWaiting(), onLater())}>Don’t Wait</button>
            : busy > 0 ? <button className="primary" onClick={wait}>Install When Lanes Finish</button>
            : <button className="primary" onClick={() => void restart()}>Install and Relaunch</button>}
          {(waiting || busy > 0) && <button onClick={() => void restart()}>Relaunch Now</button>}
          <button onClick={onLater}>Remind Me Later</button>
          <button className="update-skip" onClick={onSkip}>
            Skip This Version
          </button>
        </div>
      </div>
    </Dialog>
  );
}
