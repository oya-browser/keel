// A visible, ordered list with one retryable head. Removing a message is a deliberate action.
import { useState } from "preact/hooks";
import type { Open, Controller, Queued } from "./controller";
import { optionLabel } from "./chat-options";
import { Icon } from "./icons";

function label(item: Queued, first: boolean, sending: boolean) {
  if (item.changed) return "Lane changed";
  if (item.failed) return "Unconfirmed";
  return first && sending ? "Sending" : "Queued";
}

/** Confirm removal in the same row so identical messages and their order stay visible. */
export function Waiting({ open, app, online, chat }: { open: Open; app: Controller; online: boolean; chat: boolean }) {
  const [removing, remove] = useState<string>();
  if (!open.queued.length && !open.previews?.length) return null;
  const changed = open.queued.some((m) => m.changed);
  const reattach = open.queued[0]?.changed && open.queued[0].attachments.length > 0;
  return (
    <>
      {!chat && open.queued.length > 0 && <p class="failure" role="status">Switch this lane back to Chat on the computer to retry queued messages.</p>}
      {chat && changed && <p class="queue-note" role="status">This lane changed. {reattach ? "Remove the message and attach the pictures again." : "Check the destination before retrying."}</p>}
      {open.queued[0]?.failed && open.queued[0]?.steerAfter !== undefined &&
        <p class="queue-note" role="alert">Check the conversation. This message won’t be sent again automatically.</p>}
      <ul class="queued" aria-label="Queued messages">
        {open.previews?.map((m) => (
          <li key={m.id} role="status">
            <span class={m.unconfirmed ? "queued-text uncertain" : "queued-text"}>
              <b>{m.unconfirmed ? "Unconfirmed" : m.sending ? "Sending" : m.terminal ? "Sent to terminal" : "Sent"}</b>{m.text || "Picture"}
            </span>
            {m.unconfirmed && <button class="link" onClick={() => app.dismissPreview(m.id)}>Dismiss</button>}
          </li>
        ))}
        {open.queued.map((m, i) => (
          <li key={m.id}>
            <span class="queued-text"><b>{label(m, i === 0, open.sending)}</b>{m.text || (m.attachments.length === 1 ? "Picture" : "Pictures")}{m.options && <small>{optionLabel(m.options)}</small>}</span>
            {m.id === removing ? (
              <>
                <button class="link" onClick={() => remove(undefined)}>Cancel</button>
                <button class="link danger" disabled={open.sending} onClick={() => { remove(undefined); app.unqueue(m.id); }}>Remove</button>
              </>
            ) : (
              <>
                {i === 0 && m.failed && m.steerAfter === undefined && chat && !reattach && <button class="link" disabled={!online || !open.canRetry || open.sending} onClick={() => app.retryQueued(m.id)}>Retry</button>}
                <button disabled={open.sending} aria-label="Remove from the queue" onClick={() => remove(m.id)}><Icon name="close" size={12} /></button>
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
