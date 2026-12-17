// A phone can request a Chat in this project. The desktop owns the layout and chooses
// whether the conversation is new, an already-open lane, or a read-only external session.
import type { Agent, Lane } from "./store";

interface Request {
  id: string;
  provider: Agent;
  session?: string | null;
  wt?: string | null;
  live?: boolean;
  title?: string | null;
  source?: string | null;
  revision?: number | null;
}

/** Retries reuse the desktop's lane and never take focus from the active conversation. */
export function phoneLane(project: string, lanes: Record<string, Lane>, event: unknown): Lane | undefined {
  const data = (event as { data?: Request })?.data;
  if (!data?.id || !data.provider) return;
  const wt = data.wt ?? undefined;
  const current = lanes[data.id];
  if (current) return current.project === project ? current : undefined;
  if (data.session) {
    const open = Object.values(lanes).find((l) => l.project === project && l.known &&
      l.agent === data.provider && l.session === data.session && l.wt === wt);
    if (open) return open;
  }
  return {
    id: data.id, project, agent: data.provider, interface: "chat", wt, isolated: !!wt,
    session: data.session ?? crypto.randomUUID(), known: !!data.session, elsewhere: !!data.live,
    naming: { revision: data.revision ?? 0, source: data.source }, title: data.title || (data.session ? "Untitled session" : "New chat"),
    conv: { turns: [] }, running: false, loaded: !data.session, queued: [], jobs: [], pending: [],
  };
}
