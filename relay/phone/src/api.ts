// The calls the page makes to the computer, as the desktop window makes them: the same paths
// and bodies (`docs/mobile-api.md`), carried over the sealed session with the phone's token.
import { utf8 } from "./bytes";
import type { Transport } from "./connection";
import { Cut } from "./session";
import { events, type ServerEvent } from "./sse";

/** The most a plain (not streamed) answer may be; nothing the page asks for is near it. */
const MOST = 2 * 1024 * 1024;
/** A missing reply or a lane that never catches up must yield a retry within ten seconds. */
export const REQUEST_MS = 10_000;
/** Allow two missed 15-second keep-alives before replacing a silent live stream. */
export const SILENCE_MS = 35_000;
const OK = 200;
const MULTIPLE_CHOICES = 300;
/** The token is not one the computer accepts: not confirmed yet, or the phone was removed. */
export const UNAUTHORIZED = 401;
/** These terminal responses reject a request before the first byte reaches the PTY. */
export const TERMINAL_REFUSALS = new Set([400, 404, 409, 413, 422]);

/** The computer answered, and the answer was a refusal. `message` is its own sentence. */
export class Refused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "Refused";
  }
}

export interface Api {
  get<T>(path: string, signal?: AbortSignal): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  /** Post bytes as they are: a file, for the computer to keep. */
  upload<T>(path: string, bytes: Uint8Array): Promise<T>;
  /** An event stream. Ends when the stream does; throws when it is cut. `stop` ends it early. */
  stream(path: string, ready?: (event: ServerEvent) => boolean): { events: AsyncGenerator<ServerEvent>; stop(): void };
}

/** `token` is read on every call: it is learned while the page is already connected. */
export function api(connection: Transport, token: () => string | undefined, unauthorized: () => void): Api {
  function headers(json: boolean) {
    const value = token();
    const result: [string, string][] = [];
    if (value) result.push(["authorization", `Bearer ${value}`]);
    if (json) result.push(["content-type", "application/json"]);
    return result;
  }
  async function whole(body: AsyncIterable<Uint8Array>, cancel: () => void): Promise<string> {
    const decoder = new TextDecoder();
    let said = "";
    for await (const chunk of body) {
      said += decoder.decode(chunk, { stream: true });
      if (said.length > MOST) {
        cancel();
        throw new Refused(0, "The answer was too large.");
      }
    }
    return said + decoder.decode();
  }
  async function ask(signal: AbortSignal, method: string, path: string, body?: unknown) {
    // Bytes go as they are; anything else is JSON.
    const raw = body instanceof Uint8Array;
    const sent = body === undefined ? undefined : raw ? body : utf8(JSON.stringify(body));
    const answer = await connection.request({ signal, method, path, headers: headers(body !== undefined && !raw), body: sent });
    if (answer.status >= OK && answer.status < MULTIPLE_CHOICES) return answer;
    if (answer.status === UNAUTHORIZED) {
      answer.cancel();
      unauthorized();
      throw new Refused(UNAUTHORIZED, "Not paired.");
    }
    throw new Refused(answer.status, await whole(answer.body, answer.cancel));
  }
  async function json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const request = new AbortController();
    const abort = () => request.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, REQUEST_MS);
    try {
      const answer = await ask(request.signal, method, path, body);
      const said = await whole(answer.body, answer.cancel);
      return (said ? JSON.parse(said) : undefined) as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  return {
    get: (path, signal) => json("GET", path, undefined, signal),
    post: (path, body) => json("POST", path, body ?? {}),
    upload: (path, bytes) => json("POST", path, bytes),
    stream(path, ready = () => true) {
      const request = new AbortController();
      const stop = () => request.abort();
      async function* read() {
        let live = false;
        let timer = setTimeout(stop, REQUEST_MS);
        const heartbeat = () => {
          if (!live) return;
          clearTimeout(timer);
          timer = setTimeout(stop, SILENCE_MS);
        };
        try {
          const answer = await ask(request.signal, "GET", path);
          for await (const event of events(answer.body, heartbeat)) {
            if (request.signal.aborted) throw new Cut("cancelled");
            if (!live && ready(event)) {
              live = true;
              heartbeat();
            }
            yield event;
          }
        } finally {
          clearTimeout(timer);
          // Includes parse errors and consumers returning early.
          stop();
        }
      }
      return { events: read(), stop };
    },
  };
}
