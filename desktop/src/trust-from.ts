// Trust can come from a folder above a project, so one decision changes several projects: read them
// all again, and keep which folder decided for the places that say why.
import { get } from "./api";
import { useStore } from "./store";

export interface Trusted { trusted: boolean; trust?: "own" | "inherited" | "refused" | "none"; folder?: string | null }

/** The folder above this project whose trust it has, if that is where it comes from. */
export const trustedThrough = (p?: Trusted) => (p?.trust === "inherited" ? p.folder ?? undefined : undefined);

/** Ask every open project's daemon again, after a decision that reaches past one project. */
export async function readTrustAgain() {
  await Promise.all(Object.values(useStore.getState().projects).map(async (p) => {
    if (!p.endpoint) return;
    const said = await get<Trusted>(p.endpoint, "/api/permissions").catch(() => undefined);
    if (said) useStore.setState((s) => s.projects[p.path] ? {
      trusted: { ...s.trusted, [p.path]: said.trusted },
      trustFrom: { ...s.trustFrom, [p.path]: trustedThrough(said) },
    } : {});
  }));
}

/** The trusted folder a project made in `folder` would inherit trust from. Asked of any open
 *  project's daemon: with none open there is nobody to ask, and the status bar says it afterwards. */
export async function trustAbove(folder: string): Promise<string | undefined> {
  const ep = Object.values(useStore.getState().projects).find((p) => p.endpoint)?.endpoint;
  return ep && ((await get<string | null>(ep, "/api/permissions/within", { folder }).catch(() => null)) ?? undefined);
}
