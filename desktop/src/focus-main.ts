// Back to where the person types, and the one way out of the café, which always leads there.
import { useStore } from "./store";
import { terminalLease } from "./typers";
import { requestChatFocus } from "./chat-focus";

/** The lane's terminal, or a chat lane's composer. */
export const focusMain = (lane: string) => { if (useStore.getState().lanes[lane]?.interface === "terminal") terminalLease(lane)?.focus(); else requestChatFocus(lane); };
/** A chat shows the café above its conversation; over a terminal it covers the agent, so it is a separate choice. */
const covers = (lane?: string) => !!lane && useStore.getState().lanes[lane]?.interface === "terminal";
export const cafeOpen = (state: { cafe: boolean; cafeOver: boolean; lanes: Record<string, { interface?: string } | undefined> }, lane: string) => state.lanes[lane]?.interface === "terminal" ? state.cafeOver : state.cafe;
function setCafe(lane: string, on: boolean) {
  if (covers(lane)) return useStore.setState({ cafeOver: on });
  useStore.setState({ cafe: on });
  try { if (on) localStorage.removeItem("keel.cafe.hidden"); else localStorage.setItem("keel.cafe.hidden", "1"); } catch { /* It holds for this launch. */ }
}
/** What was covered is `inert` until React has drawn it without the café, so focus waits a frame. */
export function closeCafe(lane: string) { setCafe(lane, false); requestAnimationFrame(() => focusMain(lane)); }
/** Where typing happens now. A terminal under the café is out of reach until the café closes. */
export const focusTyping = (lane: string) => { if (covers(lane) && useStore.getState().cafeOver) closeCafe(lane); else focusMain(lane); };
export const toggleCafe = (lane: string) => { if (cafeOpen(useStore.getState(), lane)) closeCafe(lane); else setCafe(lane, true); };
