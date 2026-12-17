// The page's way to the computer when the computer itself served the page: plain requests to
// the address it came from. Used on Wi-Fi and Tailscale, where there is no relay in between
// and nothing to seal: Tailscale encrypts the path, and Wi-Fi is said to be unencrypted where
// the person chooses it.
import type { Begun, Status, Transport } from "./connection";
import { Cut, type Answer, type Ask } from "./session";

interface Options {
  /** `fetch`, against the address the page was served from. */
  ask: typeof fetch;
  changed(status: Status): void;
  began?(session: Begun): void;
  now?(): number;
}

const UNREACHABLE = "Can’t reach the computer.";

export class Direct implements Transport {
  status: Status = { kind: "connecting" };
  private started = false;
  private closed = false;
  private open = new Set<AbortController>();

  constructor(private readonly options: Options) {}

  retry() {
    if (this.closed) return;
    // There is no connection to make: the first request says whether the computer is there.
    this.set({ kind: "online" });
    if (this.started) return;
    this.started = true;
    this.options.began?.({ confirm: "" });
  }

  close() {
    this.closed = true;
    for (const request of this.open) request.abort();
  }

  async request(ask: Ask): Promise<Answer> {
    if (this.closed || ask.signal?.aborted) throw new Cut("closed");
    const control = new AbortController();
    this.open.add(control);
    const release = () => {
      this.open.delete(control);
      ask.signal?.removeEventListener("abort", cancel);
    };
    const cancel = () => control.abort();
    ask.signal?.addEventListener("abort", cancel, { once: true });
    control.signal.addEventListener("abort", release, { once: true });
    try {
      const answer = await this.options.ask(ask.path, { method: ask.method, headers: ask.headers, body: ask.body as BodyInit | undefined, signal: control.signal });
      if (control.signal.aborted) throw new Cut("cancelled");
      this.set({ kind: "online" });
      return { status: answer.status, headers: [...answer.headers.entries()], body: this.read(answer, control.signal, release), cancel };
    } catch {
      release();
      if (control.signal.aborted) throw new Cut("cancelled");
      throw this.lost();
    }
  }

  private async *read(answer: Response, signal: AbortSignal, release: () => void): AsyncGenerator<Uint8Array> {
    const reader = answer.body?.getReader();
    const stop = () => void reader?.cancel().catch(() => undefined);
    let complete = false;
    signal.addEventListener("abort", stop, { once: true });
    try {
      if (signal.aborted) throw new Cut("cancelled");
      for (;;) {
        const chunk = await reader?.read();
        if (signal.aborted) throw new Cut("cancelled");
        if (!chunk || chunk.done) {
          complete = true;
          return;
        }
        yield chunk.value;
      }
    } catch {
      // Cancelled by this page is an ending; anything else is the computer going away.
      if (!signal.aborted) throw this.lost();
      throw new Cut("cancelled");
    } finally {
      signal.removeEventListener("abort", stop);
      if (!complete && !signal.aborted) stop();
      reader?.releaseLock();
      release();
    }
  }

  private lost(): Cut {
    if (!this.closed) this.set({ kind: "reconnecting", since: this.status.kind === "reconnecting" ? this.status.since : (this.options.now?.() ?? Date.now()) });
    return new Cut(UNREACHABLE);
  }

  private set(status: Status) {
    if (status.kind === this.status.kind) return;
    this.status = status;
    this.options.changed(status);
  }
}
