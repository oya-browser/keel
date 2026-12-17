// Bound a single logical event across frame boundaries without limiting a long-lived stream.
import { expect, test } from "vitest";
import { utf8 } from "../src/bytes";
import { events } from "../src/sse";

test("two complete large snapshots may exceed the budget together", async () => {
  const frame = utf8("x".repeat(32 * 1024));
  async function* body() {
    for (let i = 0; i < 2; i++) {
      yield utf8("data: ");
      for (let j = 0; j < 256; j++) yield frame;
      yield utf8("\r\n\r\n");
    }
  }
  let received = 0;
  for await (const event of events(body())) {
    expect(event.data).toHaveLength(8 * 1024 * 1024);
    received++;
  }
  expect(received).toBe(2);
});

test("empty data lines cannot grow an unbounded list of fragments", async () => {
  async function* body() {
    yield utf8("data:\n".repeat(65_537));
  }
  await expect(events(body()).next()).rejects.toThrow("too large");
});
