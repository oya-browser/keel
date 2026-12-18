// A browser can start a smooth Arrow Up scroll with a movement of just a fraction of a line.
import { CHAT_BOTTOM_TOLERANCE } from "./chat-constants";

/** Only movement toward the tail can resume following. The first upward frame can still be
 *  inside the bottom tolerance even though the person is leaving the latest reply. */
export function returnedToBottom(previousTop: number, view: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">): boolean {
  return view.scrollTop > previousTop && view.scrollHeight - view.scrollTop - view.clientHeight <= CHAT_BOTTOM_TOLERANCE;
}
