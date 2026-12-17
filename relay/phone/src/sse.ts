// Reads a `text/event-stream` body by hand: a relayed stream is bytes over the sealed session,
// not something `EventSource` can open.
export interface ServerEvent {
  event: string;
  data: string;
}

// The gateway reads at most 8 MiB per snapshot. Allow another window for JSON framing.
const MAX_EVENT_BYTES = 16 * 1024 * 1024;
// Also bound the array overhead of streams made of tiny fragments or empty data fields.
const MAX_PARTS = 65_536;
const LF = 10;

/** The events in `body`, as they complete. Comment lines (the keep-alive) are dropped. */
export async function* events(body: AsyncIterable<Uint8Array>, alive?: () => void): AsyncGenerator<ServerEvent> {
  // Streaming: a character can arrive split across two chunks.
  const decoder = new TextDecoder();
  const pending: string[] = [];
  let event = "message";
  let data: string[] = [];
  let bytes = 0;
  let parts = 0;
  for await (const chunk of body) {
    alive?.();
    // Scan each byte once. Check the wire length before decoding, even if the peer never
    // terminates a line. The caller stops the underlying transport on any parsing error.
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(LF, start);
      const end = newline < 0 ? chunk.length : newline + 1;
      bytes += end - start;
      if (bytes > MAX_EVENT_BYTES || ++parts > MAX_PARTS) throw new RangeError("This event is too large.");
      const piece = decoder.decode(chunk.subarray(start, end), { stream: true });
      if (newline < 0) {
        pending.push(piece);
        break;
      }
      start = end;
      const raw = (pending.length ? pending.join("") + piece : piece).slice(0, -1);
      pending.length = 0;
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line === "") {
        bytes = parts = 0;
        if (data.length) yield { event, data: data.join("\n") };
        event = "message";
        data = [];
      } else if (line.startsWith("event:")) event = line.slice("event:".length).trim();
      else if (line.startsWith("data:")) data.push(line.slice("data:".length).replace(/^ /, ""));
    }
  }
}
