// Updates: the Tauri updater against the public releases feed. Checked at launch and every six
// hours, downloaded in the background, and installed only when the person says — a restart ends
// every agent the app is running, so it is never Oya Factory's decision to make.

import { useSyncExternalStore } from "react";
import { MAC } from "./keys";

export type Update =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "current" }
  /// A newer version exists and this copy cannot install it: a .deb or .rpm, which the system's
  /// package manager owns. Said, with the way to get it, and never downloaded.
  | { state: "available"; version: string }
  | { state: "downloading"; version: string }
  /// `waiting`: the person chose to install once every lane is idle (`installWhenIdle`).
  | { state: "ready"; version: string; notes?: string; waiting?: boolean }
  | { state: "installing"; version: string }
  | { state: "failed"; why: string };

let now: Update = { state: "idle" };
const listeners = new Set<() => void>();
const put = (u: Update) => {
  now = u;
  listeners.forEach((l) => l());
};
export const useUpdate = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => now,
  );

const SIX_HOURS = 6 * 60 * 60 * 1000;
let started = false;

/// Look for an update and fetch it. Quiet on the way: only a finished download is shown, and a
/// failed check is kept for Settings rather than raised — being offline is not news.
export async function check(): Promise<void> {
  if (now.state === "checking" || now.state === "downloading" || now.state === "ready" || now.state === "installing") return;
  put({ state: "checking" });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check({ timeout: 30_000 });
    if (!update) return put({ state: "current" });
    // Before the download, not after: the feed's Linux entry is the AppImage, and a package
    // install handed those bytes fails at "Update now" — an offer that cannot be taken.
    if ((await canSelfUpdate()) === false) return put({ state: "available", version: update.version });
    put({ state: "downloading", version: update.version });
    await update.download();
    pending = update;
    put({ state: "ready", version: update.version, notes: update.body ?? undefined });
  } catch (e) {
    put({ state: "failed", why: e instanceof Error ? e.message : String(e) });
  }
}

let pending: { install(): Promise<void> } | undefined;

/// Where a copy that cannot update itself gets the next one.
export const DOWNLOAD_PAGE = "https://github.com/oya-browser/keel-releases/releases/latest";

/// Whether this copy replaces itself, asked of the shell (`self_update`), which reads how it was
/// packaged. An answer that is not a plain `false` means it does, as every build before did.
async function canSelfUpdate(): Promise<unknown> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke("self_update");
  } catch {
    return true;
  }
}

/// Install what was downloaded and start again on it.
export async function restart(): Promise<void> {
  if (!pending || now.state !== "ready") return;
  const update = pending;
  stopWaiting();
  put({ state: "installing", version: now.version });
  try {
    // The daemons first: the installer replaces `keel` beside the app, and Windows will not
    // write a file a process is running. They come back on their own if the install fails.
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("stop_all");
    await update.install();
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    // Said, not swallowed: an app run from the disk image, or one macOS moved aside on first
    // launch, cannot replace itself, and a button that does nothing when clicked is worse.
    pending = undefined;
    put({ state: "failed", why: `The update could not install: ${e instanceof Error ? e.message : String(e)}. ${MAC ? "Move Oya Factory to Applications and try again." : `Download the new version from ${DOWNLOAD_PAGE}.`}` });
  }
}

/// How long every lane must stay idle before a waiting install relaunches: a turn's end, its
/// checks and the commit after them are separate moments, and the gap between two is not the end.
export const QUIET_MS = 5_000;

let stopWait: (() => void) | undefined;

/// Install once nothing is working, rather than stopping what is. `working` counts the lanes a
/// relaunch would interrupt; `subscribe` says when that may have changed. A lane that starts
/// working in the quiet spell puts the install off again.
export function installWhenIdle(working: () => number, subscribe: (listener: () => void) => () => void): void {
  if (stopWait || now.state !== "ready") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    if (working() > 0) {
      clearTimeout(timer);
      timer = undefined;
    } else {
      timer ??= setTimeout(() => {
        if (working() > 0) return void (timer = undefined);
        stopWaiting();
        void restart();
      }, QUIET_MS);
    }
  };
  const unsubscribe = subscribe(look);
  stopWait = () => {
    clearTimeout(timer);
    unsubscribe();
    stopWait = undefined;
    if (now.state === "ready") put({ ...now, waiting: false });
  };
  put({ ...now, waiting: true });
  look();
}

/// Stop waiting for the lanes: the update stays downloaded and offered.
export function stopWaiting(): void {
  stopWait?.();
}

/// Once per app: a dev build never checks, since there is nothing to update it to.
export function watchForUpdates() {
  // `VITE_UPDATE_DEMO=1 make dev` shows the update dialog with a pretend version, so the offer
  // can be looked at without a release; Install does nothing there, since nothing downloaded.
  if (import.meta.env.DEV && import.meta.env.VITE_UPDATE_DEMO && !started) {
    started = true;
    put({ state: "ready", version: "9.9.9", notes: "• A finished lane says so, unless it is the one on screen.\n• Lane times read \"1m ago\".\n• Uncommitted files read \"12 uncommitted\"." });
  }
  if (started || import.meta.env.DEV) return;
  started = true;
  void check();
  setInterval(() => void check(), SIX_HOURS);
}

export const SKIP = "keel.update.skip";

/** A skipped download must never relaunch on its own, even if storage is unavailable. */
export function skipVersion(version: string): void {
  stopWaiting();
  try {
    localStorage.setItem(SKIP, version);
  } catch {
    // Dismissing the dialog still covers this launch.
  }
}

/// The version the person chose to skip: it is not offered again on its own, only from the button.
export function skipped(): string | null {
  try {
    return localStorage.getItem(SKIP);
  } catch {
    return null;
  }
}

/// Whether the offer opens by itself: once per launch, and never for a skipped version.
export function offers(version: string, skip: string | null, dismissed: boolean): boolean {
  return !dismissed && skip !== version;
}
