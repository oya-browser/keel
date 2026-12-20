// The thumb action belongs to the current draft. Stopping a running agent lives in the header.
import { Icon, Spinner } from "./icons";
import { MicButton, type Mic } from "./voice";

const DOUBLE_TAP_MS = 400;

/** Keep duplicate taps off the outgoing draft and the microphone replacing its button.
 *  A new draft can be sent immediately. Stopping dictation always works. */
export function composerTaps() {
  let busy = false;
  let listenAfter = 0;
  return {
    begin() { return !busy && (busy = true); },
    sent() { listenAfter = performance.now() + DOUBLE_TAP_MS; },
    end() { queueMicrotask(() => { busy = false; }); },
    dictate(mic: Mic) {
      if (mic.listening || (!busy && performance.now() >= listenAfter)) mic.toggle();
    },
  };
}

interface Options {
  mic: Mic;
  online: boolean;
  composed: boolean;
  sending: boolean;
  ready: boolean;
  queue: boolean;
  adding: boolean;
  send(): void;
}

/** Keep Stop dictating available as partial results arrive. Never send a partial transcript on a tap. */
export function MessageAction({ mic, online, composed, ready, sending, queue, adding, send }: Options) {
  if (mic.listening || (!composed && !sending && !adding))
    return mic.supported ? <MicButton mic={mic} disabled={!online && !mic.listening} /> : null;
  const busy = sending || adding;
  const name = sending ? "Sending…" : adding ? "Uploading…" : queue ? "Queue" : "Send";
  return (
    <button type="button" class={`message-action${queue && !busy ? " enqueue" : ""}`}
      aria-label={name} aria-busy={busy} disabled={busy || !ready}
      onPointerDown={(e) => e.preventDefault()} onClick={send}>
      {busy ? <Spinner /> : queue ? "Queue" : <>Send <Icon name="up" size={16} /></>}
    </button>
  );
}
