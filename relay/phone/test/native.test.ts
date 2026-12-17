// Installed mobile shells may send the first bytes before HEAD and only support late cancellation.
import { beforeEach, expect, test, vi } from "vitest";
import { nativeFetch } from "../src/native";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
beforeEach(() => invoke.mockReset());

test("cancel releases the caller before headers and stops an older shell again at HEAD", async () => {
  const request = new AbortController();
  let head!: (response: object) => void;
  invoke.mockImplementationOnce(() => new Promise((done) => (head = done))).mockResolvedValue(undefined);
  const pending = nativeFetch("/events", { signal: request.signal });
  request.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  const id = invoke.mock.calls[0][1].ask.id;
  expect(invoke).toHaveBeenLastCalledWith("direct_cancel", { id });
  head({ status: 200, headers: [] });
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledTimes(3);
});

test("body bytes arriving ahead of headers are still delivered once", async () => {
  invoke.mockImplementationOnce(async (_, { channel }) => {
    channel.onmessage({ kind: "data", bytes: [65] });
    channel.onmessage({ kind: "end" });
    return { status: 200, headers: [] };
  });
  expect(await (await nativeFetch("/events")).text()).toBe("A");
});

test("the end of a body cannot prevent cancellation of still-missing headers", async () => {
  const request = new AbortController();
  invoke.mockImplementationOnce((_, { channel }) => {
    channel.onmessage({ kind: "end" });
    return new Promise(() => {});
  }).mockResolvedValue(undefined);
  const pending = nativeFetch("/events", { signal: request.signal });
  request.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
