// Dark, Light or System, chosen in Settings › Appearance and kept on this device. The window's
// colours, every terminal's palette and the native title bar follow it, live. Dark by default:
// the app was dark only for a while, and nobody's window should change colour on an update.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSyncExternalStore } from "react";

export type Appearance = "system" | "light" | "dark";
const KEY = "keel:appearance";
/** Absent outside a page (unit tests run in Node), where everything here reads as dark. */
const page = typeof window !== "undefined";
const scheme = page ? window.matchMedia("(prefers-color-scheme: dark)") : undefined;
const listeners = new Set<() => void>();
function read(): Appearance {
  try { const value = localStorage.getItem(KEY); return value === "light" || value === "system" ? value : "dark"; }
  catch { return "dark"; }
}
const darkFor = (m: Appearance) => m === "dark" || (m === "system" && !!scheme?.matches);
let mode = page ? read() : "dark";
let snapshot = { mode, dark: darkFor(mode) };
function apply() {
  const dark = darkFor(mode);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  // The title bar and native menus; `null` follows the system. Only inside the app.
  if ("__TAURI_INTERNALS__" in window) void getCurrentWindow().setTheme(mode === "system" ? null : mode).catch(() => undefined);
  if (snapshot.mode === mode && snapshot.dark === dark) return;
  snapshot = { mode, dark };
  for (const listener of listeners) listener();
}
export function setAppearance(value: Appearance) {
  mode = value;
  try { localStorage.setItem(KEY, value); } catch { /* Apply for this launch if storage is unavailable. */ }
  if (page) apply();
}
export function onAppearance(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function isDark() { return snapshot.dark; }
export function useAppearance() { return useSyncExternalStore(onAppearance, () => snapshot, () => snapshot); }
const storage = (event: StorageEvent) => { if (event.key === KEY || event.key === null) { mode = read(); apply(); } };
if (page) {
  scheme?.addEventListener("change", apply);
  window.addEventListener("storage", storage);
  apply();
}
if (import.meta.hot) import.meta.hot.dispose(() => {
  scheme?.removeEventListener("change", apply);
  if (page) window.removeEventListener("storage", storage);
});
