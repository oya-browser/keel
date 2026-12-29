// Whether the Café button is offered: a preference of this computer, since it is the graphics that differ.
import { useSyncExternalStore } from "react";

const KEY = "keel.cafe.button", listeners = new Set<() => void>();
/** Off until asked for on Linux, where nobody has tried these graphics yet. */
const usual = () => !(/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent));
const read = () => { try { const kept = localStorage.getItem(KEY); return kept === null ? usual() : kept === "on"; } catch { return usual(); } };
let shown = read();
export const cafeButton = () => shown;
export const useCafeButton = () => useSyncExternalStore((run) => (listeners.add(run), () => listeners.delete(run)), cafeButton, () => false);
export function setCafeButton(on: boolean) {
  shown = on; listeners.forEach((run) => run());
  try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* It holds for this launch. */ }
}
