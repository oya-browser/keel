// Settings › Devices keeps following the gateway through a restart rather than showing an error.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { beginPairing, persisting, type GatewayView } from "./devices";

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const endpoint = { port: 7787, token: "test" };
const connected = () => ({ ...endpoint });
const idle: GatewayView = {
  version: 1, reach: "relay", port: 7787, usual: 7787, listening: null, why: null,
  pending: false, relay: { state: "idle" }, account: { state: "signed-in" }, devices: [],
};
const prompt = "Sign in to Oya to use 4G.";

test.each([422, 503])("a stale 4G sign-in refreshes the account once after a %i refusal", async (status) => {
  const next = status === 422 ? { ...idle, relay_sign_in_required: true } : idle;
  const request = vi.fn().mockResolvedValueOnce(new Response(prompt, { status })).mockResolvedValueOnce(Response.json(next));
  vi.stubGlobal("fetch", request);
  const result = await beginPairing(endpoint, idle, connected);
  expect(result?.refresh?.relay_sign_in_required).toBe(true);
  expect(result?.begun).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(expect.stringMatching(/\/api\/gateway$/), expect.objectContaining({ method: "GET" }));
});

test("neither pairing action requests a code with a known refusal", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  await beginPairing(endpoint, { ...idle, account: { state: "signed-out" } }, connected);
  await beginPairing(endpoint, { ...idle, relay_sign_in_required: true }, connected);
  expect(request).not.toHaveBeenCalled();
});

test.each([[403, prompt], [503, "Relay unavailable"]] as const)("a %i failure keeps its error", async (status, reason) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(reason, { status })));
  await expect(beginPairing(endpoint, idle, connected)).rejects.toMatchObject({ status, message: reason });
});

test("a rejected relay account does not block free pairing", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ code: "123456" })));
  const result = await beginPairing(endpoint, { ...idle, reach: "lan", relay_sign_in_required: true }, connected);
  expect(result?.begun?.code).toBe("123456");
});

test("a delayed pairing code survives reconnect only to the same gateway", async () => {
  for (const next of [connected(), { ...endpoint, port: 7788 }, { ...endpoint, token: "new" }, undefined]) {
    let active: typeof endpoint | undefined = endpoint;
    let reply!: (response: Response) => void;
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => { reply = resolve; }));
    const pending = beginPairing(endpoint, idle, () => active);
    active = next;
    reply(Response.json({ url: "https://relay.example/pair" }));
    const result = await pending;
    if (next?.token === endpoint.token && next.port === endpoint.port) expect(result?.begun?.url).toBe("https://relay.example/pair");
    else expect(result).toBeUndefined();
  }
});

test("a gateway that comes back within the retries is followed again, and no error is shown", async () => {
  let calls = 0;
  const done = persisting(async () => { calls++; if (calls < 4) throw new Error("Load failed"); }, () => true, 5, 1000);
  await vi.advanceTimersByTimeAsync(3000);
  await expect(done).resolves.toBeUndefined();
  expect(calls).toBe(4);
});

test("one that never comes back is said, after the last try", async () => {
  const done = persisting(async () => { throw new Error("Load failed"); }, () => true, 3, 1000);
  const said = expect(done).rejects.toThrow("Load failed");
  await vi.advanceTimersByTimeAsync(5000);
  await said;
});

test("a connection that worked for a while earns a fresh set of retries when it drops", async () => {
  let calls = 0;
  const done = persisting(async (progressed) => {
    calls++;
    if (calls === 3) progressed();
    if (calls < 6) throw new Error("dropped");
  }, () => true, 3, 1000);
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(done).resolves.toBeUndefined();
  expect(calls).toBe(6);
});

test("leaving the section stops looking", async () => {
  let live = true;
  let calls = 0;
  const done = persisting(async () => { calls++; throw new Error("Load failed"); }, () => live, 10, 1000);
  await vi.advanceTimersByTimeAsync(1000);
  live = false;
  await vi.advanceTimersByTimeAsync(5000);
  await done.catch(() => undefined);
  expect(calls).toBe(2);
});
