// Chat can join the current live turn. A failed acknowledgment can never
// become a second command. The protocol has no idempotency key for this method.
import { supportsSteering } from "../../../desktop/src/chat-constants";
import { Refused, type Api } from "./api";
import type { LaneInfo, Open } from "./controller";

/** Only text for the current live destination may pass straight to the runtime. */
export function canSteer(open: Open, lane: LaneInfo | undefined, text: string, files: number) {
  return !!lane && lane.interface === "chat" && !lane.elsewhere && supportsSteering(lane.agent) &&
    open.readState === "live" && open.view.loaded && open.view.running && open.canRetry && !open.sending &&
    !open.queued.length && !files && !!text.trim() && !text.trimStart().startsWith("/");
}

/** Only an explicit decline or a missing runtime is proof that the prompt was not submitted. */
export type SteerResult = "accepted" | "declined" | "uncertain" | "blocked";

/** A timeout or malformed acknowledgment is ambiguous even when the conversation goes idle. */
export async function steerTurn(api: Api, open: Open, prompt: string): Promise<SteerResult> {
  try {
    const reply = await api.post<{ ok?: boolean }>(`/p/${open.project}/api/chat/control`, {
      lane: open.lane, method: "steer", prompt,
    });
    if (reply?.ok === true) return "accepted";
    if (reply?.ok === false) return "declined";
  } catch (error) {
    if (error instanceof Refused && error.status === 404) return "declined";
  }
  return "uncertain";
}
