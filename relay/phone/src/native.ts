// The app's same-network fetch adapter. Only native code can reach a paired local address
// from the webview. Cancelling before headers must also release older native requests.
import { Channel, invoke } from "@tauri-apps/api/core";

type Part = { kind: "data"; bytes: number[] } | { kind: "end" } | { kind: "cut"; reason: string };
type Head = { status: number; headers: [string, string][] };

const NO_CONTENT = 204;
let next = 1;

/** Tell the app which computer this phone is paired with on its network. */
export const pairWith = (address: string) => invoke<void>("direct_address", { address });

/** Start buffering immediately because the native channel can beat the response headers. */
export async function nativeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const id = next++;
  const signal = init.signal;
  const cancelled = new DOMException("The request was cancelled.", "AbortError");
  if (signal?.aborted) throw cancelled;
  const channel = new Channel<Part>();
  const body = init.body ? [...new Uint8Array(init.body as ArrayBuffer | Uint8Array)] : undefined;
  const headers = [...new Headers(init.headers).entries()];
  const ask = { id, method: init.method ?? "GET", path: String(input), headers, body };
  const cancel = () => void invoke("direct_cancel", { id }).catch(() => undefined);
  let abort: () => void;
  let rejectHead: (error: Error) => void;
  const aborted = new Promise<never>((_, reject) => { rejectHead = reject; });
  let receivedHead = false;
  let ended = false;
  const release = () => {
    signal?.removeEventListener("abort", abort);
    channel.onmessage = () => {};
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => {
        release();
        cancel();
        rejectHead(cancelled);
        controller.error(cancelled);
      };
      signal?.addEventListener("abort", abort, { once: true });
      channel.onmessage = (part) => {
        if (part.kind === "data") return controller.enqueue(new Uint8Array(part.bytes));
        ended = true;
        // The body channel and the command result are independent. Keep the abort hook
        // until both have arrived, including when a complete body precedes HEAD.
        if (receivedHead) release();
        if (part.kind === "end") controller.close();
        else controller.error(new TypeError(part.reason));
      };
    },
    cancel() { release(); cancel(); },
  });
  const starting = invoke<Head>("direct_request", { ask, channel }).then((head) => {
    // An installed shell predating early cancellation only registers the task at HEAD.
    if (signal?.aborted) { cancel(); throw cancelled; }
    return head;
  });
  try {
    const head = await Promise.race([starting, aborted]);
    receivedHead = true;
    if (ended) release();
    return new Response(head.status === NO_CONTENT ? null : stream, { status: head.status, headers: head.headers });
  } catch (why) {
    release();
    throw why;
  }
}
