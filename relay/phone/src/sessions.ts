// Home loads History and installed agents on demand. The computer owns session identity
// and checkout, and a retry must find the same published lane before navigating.
import type { Api } from "./api";
import { Refused } from "./api";
import type { LaneInfo } from "./controller";

/** History summaries carry no transcript. The project, provider and checkout disambiguate IDs. */
export interface Recent {
  id: string;
  provider: string;
  title?: string;
  wt?: string | null;
  last_active?: string;
  messages: number;
  live: boolean;
}

/** Only the agent's public label and availability are needed on the phone. */
export interface Choice {
  id: string;
  name: string;
  installed: boolean;
  signed_in?: boolean;
}

/** A single retry identity stays with the chosen conversation across transport failures. */
export interface Launch {
  id: string;
  provider: string;
  session?: string;
  wt?: string;
}

/** Open existing terminal lanes directly except when the first action is an approval. */
export function laneLink(project: string, lane: LaneInfo, needs: boolean) {
  const surface = lane.interface === "terminal" && !needs && !lane.elsewhere ? "terminal" : "lane";
  return `#${surface}/${project}/${encodeURIComponent(lane.id)}`;
}

/** A successful desktop adoption is still checked against what the computer now lists. */
export function matchesSession(l: LaneInfo, request: Launch) {
  if (l.agent !== request.provider || l.wt !== request.wt) return false;
  return request.session ? l.known && l.session === request.session : l.id === request.id && l.interface === "chat";
}

/** Load on demand so a slow agent probe or large History never delays Home. */
export function sessionActions(api: Api, project: string, available: () => boolean, publish: (lanes: LaneInfo[]) => void) {
  const path = (part: string) => {
    if (!available() || !/^[\w-]+$/.test(project)) throw new Error("Reconnect to the project and try again.");
    return `/p/${project}/api/${part}`;
  };
  return {
    async agents() {
      const agents = await api.get<Choice[]>(path("coding-agents"));
      return agents.map(({ id, name, installed, signed_in }) => ({ id, name, installed, signed_in }));
    },
    async history() {
      const rows = await api.get<Recent[]>(path("sessions"));
      return rows.sort((a, b) => (b.last_active ?? "").localeCompare(a.last_active ?? ""));
    },
    async open(request: Launch) {
      const launched = await api.post<{ lane: string }>(path("lanes/open"), request).catch((why) => {
        if (why instanceof Refused && why.status === 404) throw new Error("Update the desktop app or refresh History, then try again.");
        throw why;
      });
      const lanes = await api.get<LaneInfo[]>(path("lanes"));
      const lane = lanes.find((l) => l.id === launched.lane && matchesSession(l, request));
      if (!lane || !available()) throw new Error("Couldn’t confirm the open chat. Try again.");
      publish(lanes);
      return lane;
    },
  };
}

/** Controller-owned project actions keep pairing credentials out of Home. */
export type Sessions = ReturnType<typeof sessionActions>;
