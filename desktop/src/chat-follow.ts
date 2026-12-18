// Keep a reader's place while they inspect calls, then follow new activity at the bottom.
import { CHAT_BOTTOM_TOLERANCE } from "./chat-constants";

/** Pause before rows mount. A collapse can expose the bottom without a scroll event,
 *  so measure after layout and let callers cancel the check if the reader moves. */
export function inspectActivity(opening: boolean, pause: () => void, recheck: () => void): number {
  if (!opening) return requestAnimationFrame(recheck);
  pause();
  return 0;
}

/** A collapse can put the end back in view without moving the scroll offset. */
export function atChatBottom(view: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">): boolean {
  return view.scrollHeight - view.scrollTop - view.clientHeight <= CHAT_BOTTOM_TOLERANCE;
}

/** Only movement toward the tail can resume following. The first upward frame can still be
 *  inside the bottom tolerance even though the person is leaving the latest reply. */
export function returnedToBottom(previousTop: number, view: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">): boolean {
  return view.scrollTop > previousTop && atChatBottom(view);
}
