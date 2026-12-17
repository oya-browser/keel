// Own one replaceable event stream, including retry timers. Leaving a lane invalidates even a
// buffered event whose network read finished just before the reader was stopped.
import { Refused, REQUEST_MS, type Api } from "./api";
import type { ServerEvent } from "./sse";

const NOT_FOUND = 404;
const RETRY_MS = 1000;
const RETRY_LIMIT = 4;
const JITTER = 0.2;

/** A reader can restart without clearing the screen, or be retired permanently on navigation. */
export interface Reader {
  restart(): void;
  close(): void;
}

interface Feed {
  path(): string;
  ready?(event: ServerEvent): boolean;
  each(event: ServerEvent): void;
  lost?(missing: boolean): void;
}

/** Replace failed streams with bounded backoff. A missing project needs an explicit retry. */
export function follow(api: Api, feed: Feed): Reader {
  let current: ReturnType<Api["stream"]> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let closed = false;

  function stop() {
    clearTimeout(retry);
    current?.stop();
    current = undefined;
  }

  async function read() {
    if (closed) return;
    const stream = current = api.stream(feed.path(), feed.ready);
    let missing = false;
    let established: number | undefined;
    try {
      for await (const event of stream.events) {
        if (stream !== current) return;
        feed.each(event);
        if (!feed.ready || feed.ready(event)) established ??= Date.now();
      }
    } catch (why) {
      missing = why instanceof Refused && why.status === NOT_FOUND;
    }
    if (stream !== current) return;
    current = undefined;
    feed.lost?.(missing);
    // A server that sends its first event then drops must not reset the retry budget.
    if (established !== undefined && Date.now() - established >= REQUEST_MS) failures = 0;
    if (missing || closed || failures >= RETRY_LIMIT) return;
    const delay = RETRY_MS * 2 ** failures++ * (1 + Math.random() * JITTER);
    retry = setTimeout(read, delay);
  }

  void read();
  return {
    restart() { stop(); failures = 0; void read(); },
    close() { closed = true; stop(); },
  };
}
