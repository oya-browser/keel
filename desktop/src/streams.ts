// The page's side of the stream worker: open a stream, get its events in batches, close it.

import type { Arrived, Batch } from "./stream.worker";

let started: Worker | undefined;
const handlers = new Map<number, (events: Arrived[], end?: { error?: string }) => void>();
let ids = 0;

function receive(e: MessageEvent<Batch>) {
  const h = handlers.get(e.data.id);
  if (!h) return;
  if (e.data.end) handlers.delete(e.data.id);
  h(e.data.events, e.data.end);
}

/** Started by the first stream, so importing a module that may open one needs no Worker. */
function running(): Worker {
  if (!started) {
    started = new Worker(new URL("./stream.worker.ts", import.meta.url), { type: "module" });
    started.onmessage = receive;
  }
  return started;
}

export interface Stream {
  close(): void;
}

export function open(
  url: string,
  token: string,
  onEvents: (events: Arrived[]) => void,
  onEnd: (error?: string) => void,
  method: "GET" | "POST" = "GET",
): Stream {
  const id = ++ids;
  handlers.set(id, (events, end) => {
    if (events.length) onEvents(events);
    if (end) onEnd(end.error);
  });
  const worker = running();
  worker.postMessage({ type: "open", id, url, token, method });
  return {
    close() {
      handlers.delete(id);
      worker.postMessage({ type: "close", id });
    },
  };
}
