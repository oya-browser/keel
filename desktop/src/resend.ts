// Signing an agent in from a failed message, and sending that message again exactly once.
// The daemon starts a submission id once and never again, so the id is what makes this safe: a
// double click, a lost reply and a second window all repeat the same one.
import { url } from "./api";
import { cancel, start } from "./runs";
import { makeReceipt, useStore, type Lane } from "./store";

const RESENT = /-r(\d+)$/;

/** The id the next try of `id` goes under. */
export function nextId(id: string): string {
  const tries = Number(RESENT.exec(id)?.[1] ?? 0);
  return `${id.replace(RESENT, "")}-r${tries + 1}`;
}

/** Whether the lane's last message can go again: nothing is running or on its way, and no other
 *  screen, a phone for one, has sent a newer one. */
export function canResend(l: Lane | undefined): l is Lane & { sent: NonNullable<Lane["sent"]> } {
  return !!l?.sent && l.interface !== "terminal" && !l.running && !l.submitting && !l.receipt && (!l.acceptedId || l.acceptedId === l.sent.id);
}

/** Whether the failed message had already done something. Sending it again repeats that, so the
 *  person decides. */
function hadStarted(l: Lane): boolean {
  const last = l.conv.turns.at(-1);
  return !!last && (last.files.length > 0 || Object.keys(last.calls).length > 0);
}

/** Send the lane's last message again, as it was. */
export async function resend(lane: string): Promise<boolean> {
  const l = useStore.getState().lanes[lane];
  if (!canResend(l)) return false;
  const { id, prompt, attachments = [], wt, system, references = [] } = l.sent;
  const receipt = { ...makeReceipt(l, prompt, attachments, wt, system, references), id: nextId(id) };
  useStore.setState((s) => ({ lanes: { ...s.lanes, [lane]: { ...s.lanes[lane], receipt } } }));
  return useStore.getState().send(lane, prompt, attachments, system, references);
}

/** A sign-in started from a lane: the page to finish it on, and how it ended. */
export interface SignInRun { page?: string; done?: boolean; why?: string }
export const signInKey = (lane: string) => `sign-in:${lane}`;
export const cancelSignIn = (lane: string) => cancel(signInKey(lane));

/** Run the agent's own sign-in, which opens the browser. The message goes again when it succeeds,
 *  unless the person has sent something else since. Only this press sends it: after a restart the
 *  card offers to, and waits. */
export async function signInAndResend(lane: string): Promise<void> {
  const l = useStore.getState().lanes[lane];
  if (!l) return;
  const sent = l.sent?.id;
  const ep = await useStore.getState().ensure(l.project);
  start<SignInRun>(
    signInKey(lane), url(ep, "/api/coding-agents/login", { id: l.agent ?? "claude" }), ep.token, {},
    (run, e) => {
      const said = String(e.data);
      if (e.event === "done") return { ...run, done: said === "0" };
      if (e.event === "fatal") return { ...run, why: said };
      return { ...run, page: run.page ?? /https:\/\/\S+/.exec(said)?.[0] };
    },
    (run, error) => {
      const now = useStore.getState().lanes[lane];
      if (run.done && sent && now?.sent?.id === sent && !hadStarted(now)) void resend(lane);
      return { ...run, why: run.done ? undefined : run.why ?? error };
    },
  );
}
