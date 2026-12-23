// "Open pull request" in one click, for people who have never branched or committed: Oya Factory takes
// the git steps itself — a branch when the lane is on the project's main line, a commit of
// everything, then the pull request, which pushes. Each step is an existing daemon route.
import { create } from "zustand";
import { HttpError, post, type Endpoint } from "./api";
import { openPullRequest, startReview } from "./prereview";
import { promptAttachments } from "./prompt-attachments";
import type { Lane } from "./store";

/** Branches a pull request cannot come from: the line it would merge into. */
const MAIN_LINE = /^(main|master|trunk|develop|dev)$/;
const MESSAGE_LIMIT = 72;
const SLUG_LIMIT = 40;

/** The step being taken, in words a person who does not know git can read. */
export type ShipStep = "branch" | "commit" | "open";
export const STEP_WORDS: Record<ShipStep, string> = { branch: "Putting your work on its own branch…", commit: "Saving your changes…", open: "Opening it on GitHub…" };

type Git = NonNullable<Lane["git"]>;
/** Changes a commit would take; an older daemon reports only the whole list. */
/** Files not yet committed, as the daemon counts them (paths Keel keeps out excluded). */
export const unsaved = (git: Git) => git.unsaved ?? git.changes.length;

/** Whether a path git reports is one a turn wrote: turns record what the tool was given, which
 *  may be absolute, and git reports from the tree's root; an untracked folder covers its files. */
function wrote(change: { path: string; dir: boolean }, files: Set<string>): boolean {
  const p = change.path.replace(/\/$/, "");
  for (const f of files) if (f === p || f.endsWith(`/${p}`) || (change.dir && (f.startsWith(`${p}/`) || f.includes(`/${p}/`)))) return true;
  return false;
}

/** A lane's uncommitted files. A lane on its own branch owns its whole checkout, so that is its
 *  count. A lane sharing the project's tree counts only the files its own turns wrote: every
 *  shared lane showed the project's total, which said nothing about the lane. */
export function laneUnsaved(git: Git, turns: { files: string[]; dirty?: string[]; ended?: boolean }[], shared: boolean, running = false): number {
  if (!shared) return unsaved(git);
  const files = new Set(turns.flatMap((t) => t.files));
  // The turn still running: anything uncommitted now that was not when it began is its work,
  // since one lane writes a tree at a time. Counted until `turn.files` says exactly. Only while
  // the lane runs: a turn cut off by a quit never ends, and its baseline would claim every
  // later change to the tree.
  const last = turns[turns.length - 1];
  const before = running && last && !last.ended && last.dirty ? new Set(last.dirty) : undefined;
  return git.changes.filter((c) => wrote(c, files) || (before && !before.has(c.path))).length;
}
/** The work as it stands, so a closed card stays closed until this changes. */
export const shareKey = (git: Git) => `${git.head ?? ""}:${unsaved(git)}`;

/** What the share card offers: a first pull request, more changes for the one already open, or
 *  nothing — when there is no work the base or the pull request lacks, or it was closed at this
 *  state. It used to show for any lane that had ever changed a file, for good. */
export function shareOffer(git: Lane["git"], dismissed?: string): "open" | "update" | undefined {
  if (!git?.is_repo || dismissed === shareKey(git)) return undefined;
  const dirty = unsaved(git) > 0;
  if (git.pr) return dirty || (!!git.head && git.pr.head !== git.head) ? "update" : undefined;
  return dirty || (git.ahead ?? 0) > 0 ? "open" : undefined;
}

/** What the work is called: the lane's name, else its first prompt. Becomes the commit and the title. */
export function shipTitle(l: Pick<Lane, "title" | "conv">): string {
  const named = l.title && !/^untitled/i.test(l.title) ? l.title : promptAttachments(l.conv?.turns[0]?.prompt ?? "").text;
  return named.split("\n")[0].trim().slice(0, MESSAGE_LIMIT) || "Changes from Oya Factory";
}

/** A new branch name from the title, with a short suffix so a second ship never collides. */
export function branchName(title: string, suffix = Math.random().toString(36).slice(2, 6)): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, SLUG_LIMIT).replace(/-+$/, "");
  return `keel/${slug || "changes"}-${suffix}`;
}

/** Whether the lane is on a branch a pull request cannot come from, and so needs one of its own. */
export const needsBranch = (l: Pick<Lane, "wt" | "git">) => !l.wt && (!l.git?.branch || MAIN_LINE.test(l.git.branch));

/** A lane's save under way. Kept here, not in the card: a card unmounts when its lane is switched,
 *  and coming back to an idle button over a save still waiting invited a second branch. */
export interface Saving { id?: symbol; step?: ShipStep; waiting?: boolean; error?: string }
const useSavings = create<Record<string, Saving | undefined>>(() => ({}));
export const useSaving = (lane: string) => useSavings((s) => s[lane]);
export const clearSaving = (lane: string) => useSavings.setState({ [lane]: undefined });

/** The lane as it is now, its git read again: one closed meanwhile is nothing, and ends its save. */
type Current = () => Promise<Lane | undefined>;

/** How often a save tries again for a folder in use, and when it gives up: Open's own ceiling. */
const RETRY_MS = 1000;
const WAIT_MS = 15 * 60 * 1000;
const CONFLICT = 409;
const GAVE_UP = "the folder stayed in use for 15 minutes. Try again when the work in it finishes.";

/** Run `git`, again and again while a turn holds the folder. Refusing instead was the whole
 *  failure: the card appears because the agent asked for a pull request, so its own turn is still
 *  running when the person presses Save. False when the person cancelled it: the record is gone, or is a later save's. */
async function whenFree(lane: string, id: symbol, current: Current, git: (l: Lane) => Promise<unknown>): Promise<boolean> {
  const until = Date.now() + WAIT_MS;
  const cancelled = () => useSavings.getState()[lane]?.id !== id;
  for (;;) {
    try {
      const l = await current();
      if (!l && !cancelled()) clearSaving(lane);
      if (!l || cancelled()) return false;
      await git(l);
      return !cancelled();
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== CONFLICT) throw e;
      if (Date.now() > until) throw new Error(GAVE_UP, { cause: e });
    }
    if (cancelled()) return false;
    useSavings.setState((s) => ({ [lane]: { ...s[lane], waiting: true } }));
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    if (cancelled()) return false;
  }
}

/** A branch off the main line if needed, everything committed as `message`, then `next`. One at a
 *  time per lane. `current` is read again on every try, because the turn waited for may have
 *  branched or committed itself. */
async function save(lane: string, current: Current, ep: Endpoint, message: string, next: () => Promise<unknown>): Promise<void> {
  if (useSavings.getState()[lane]?.step) return;
  const id = Symbol(lane);
  const step = (now: ShipStep) => useSavings.setState({ [lane]: { id, step: now } });
  step("branch");
  try {
    const branched = await whenFree(lane, id, current, async (l) => {
      if (needsBranch(l)) await post(ep, "/api/git/branch", { action: "create", name: branchName(message) });
    });
    if (!branched) return;
    step("commit");
    const saved = await whenFree(lane, id, current, async (l) => {
      if (l.git && unsaved(l.git)) await post(ep, "/api/git/commit", { message }, { wt: l.wt });
    });
    if (!saved) return;
    step("open");
    await next();
    clearSaving(lane);
  } catch (e) {
    if (useSavings.getState()[lane]?.id === id) useSavings.setState({ [lane]: { error: e instanceof Error ? e.message : String(e) } });
  }
}

/** Save, then open. The opening's progress and link are the pull-request run's, which the dock draws. */
export async function ship(lane: string, current: Current, ep: Endpoint): Promise<void> {
  const l = await current();
  if (!l) return;
  const title = shipTitle(l);
  return save(lane, current, ep, title, async () => {
    if (!(await openPullRequest(ep, l.wt, { title, draft: false }, lane))) throw new Error("Couldn’t start. Try again in a moment.");
  });
}

/** Save under the person's own name for it, then review: "Save and continue". */
export const saveAndReview = (lane: string, current: Current, ep: Endpoint, message: string): Promise<void> =>
  save(lane, current, ep, message, async () => startReview(lane, ep, (await current())?.wt));
