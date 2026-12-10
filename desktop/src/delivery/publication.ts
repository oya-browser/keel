// All review and dock publication actions share the persisted draft and durable publication service.
import { get, post, type Endpoint } from "../api";
import type { TaskView, PrForm, Receipt, Waiting } from "./model";
import { prDraft, savedPrDraft } from "./drafts";
import { ENDED_WITHOUT_EFFECT, forgetRequest, requestId, watchReceipt } from "./actions";
import { refreshDelivery } from "./state";

/** A retry from another surface updates the same receipt without an older view regressing completion. */
export function publicationReceipt(receipt:Receipt|undefined,operations:Receipt[]=[]):Receipt|undefined {
  return receipt?.phase==="completed"?receipt:operations.find(operation=>operation.id===receipt?.id)??receipt;
}

/** Ends an Open still waiting for its checkout; refused (409) once the push has begun. */
export async function cancelOpenWait(ep: Endpoint, wait: OpenWait) {
  await post(ep, `/api/tasks/${encodeURIComponent(wait.task)}/publication/${encodeURIComponent(wait.receipt)}/cancel`, {});
}
/** Explicit review/publication reads preserve the current local edit over an older saved form. */
export async function prepareTaskForm(ep: Endpoint, lane: string) {
  let view = await get<TaskView | null>(ep, "/api/delivery/by-lane", { lane });
  if (!view) return undefined;
  if (!view.record.form.seeded) {
    await post<PrForm>(ep, `/api/tasks/${view.record.task}/form/seed`, {});
    view = await get<TaskView>(ep, `/api/tasks/${view.record.task}`);
  }
  const checkout = (view.owner ?? view.record.owner).checkout;
  const draft = prDraft(view.record.task, checkout, view.record.form);
  return { view, form: draft.form };
}
/** What the strip needs to say who an Open is waiting on, and to cancel it. */
export interface OpenWait { task: string; receipt: string; waiting: Waiting }
/** Dock and review actions cannot fall back to a second mutable-current-branch publisher.
 *  `waits` hears who the publication is waiting on while the checkout is busy, and nothing once
 *  it is not. A cancelled wait resolves false with no error: the person asked for that. */
export async function publishTask(ep: Endpoint, lane: string, prepared: { view: TaskView; form: PrForm }, waits?: (wait: OpenWait | undefined) => void) {
  const { view, form } = prepared;
  if (!view.owner || !view.identity || view.owner_error || view.control_error) throw new Error(view.owner_error ?? view.control_error ?? "Task checkout is unavailable.");
  const input = { owner: view.owner, identity: view.identity, revision: view.record.revision, form }, receipt = requestId(`publish:${view.record.task}`, input), task = view.record.task;
  await post<Receipt>(ep, `/api/tasks/${task}/publication`, { ...input, receipt });
  // In a finally: a poll that throws (the daemon restarted) must not leave "Opens when…" up for ever.
  let status: Receipt;
  try { status = await watchReceipt(ep, receipt, lane, (seen) => waits?.(seen.waiting ? { task, receipt, waiting: seen.waiting } : undefined)); }
  finally { waits?.(undefined); }
  if (ENDED_WITHOUT_EFFECT.includes(status.phase)) forgetRequest(receipt);
  if (status.phase === "stopped") return false;
  if (status.phase !== "completed") throw new Error(status.error ?? `Publication is ${status.phase}; inspect its saved request.`);
  savedPrDraft(view.record.task, view.owner.checkout, form); await refreshDelivery(ep, lane); return true;
}
