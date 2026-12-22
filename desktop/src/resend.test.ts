// A signed-out first message goes again exactly once, and never by itself after a restart.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Arrived } from "./stream.worker";

const post = vi.hoisted(() => vi.fn());
const streams = vi.hoisted(() => ({ opened: [] as { url: string; events: (e: Arrived[]) => void; end: (error?: string) => void }[] }));
vi.mock("./streams", () => ({ open: vi.fn((url: string, _t: string, events: (e: Arrived[]) => void, end: (error?: string) => void) => { streams.opened.push({ url, events, end }); return { close: vi.fn() }; }) }));
vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), post, get: vi.fn().mockResolvedValue([]) }));

import { cancelSignIn, nextId, resend, signInAndResend } from "./resend";
import { applyFrames } from "./reduce";
import { awaitsSignIn } from "./sign-in";
import { useStore as store, type Lane } from "./store";

const sent = { id: "m1", prompt: "make a page", mode: "acceptEdits" };
const sends = () => post.mock.calls.filter(([, path]) => path === "/api/chat/send").map(([, , body]) => (body as { id: string }).id);
const login = () => streams.opened.filter((s) => s.url.includes("/api/coding-agents/login"));
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  streams.opened.length = 0;
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  post.mockResolvedValue({ accepted: true, running: true });
  const lane: Lane = { id: "l", project: "/repo", title: "T", interface: "chat", agent: "claude", known: false, isolated: false,
    jobs: [], queued: [], conv: { turns: [] }, running: false, loaded: true, pending: [], draft: "", sent };
  store.setState({ lanes: { l: lane }, projects: { "/repo": { path: "/repo", name: "Repo", lanes: ["l"], endpoint: { port: 1, token: "t" } } }, order: ["/repo"], active: "l" });
});
afterEach(() => { cancelSignIn("l"); post.mockReset(); vi.unstubAllGlobals(); });

it("numbers each try of one message", () => {
  expect(nextId("m1")).toBe("m1-r1");
  expect(nextId("m1-r1")).toBe("m1-r2");
});

it("a double click resends once", async () => {
  await Promise.all([resend("l"), resend("l")]);
  expect(sends()).toEqual(["m1-r1"]);
  expect(store.getState().lanes.l.sent?.id).toBe("m1-r1");
});

it("the message goes again when the sign-in succeeds, and stays when it fails", async () => {
  await signInAndResend("l");
  login()[0].events([{ event: "line", data: "Visit https://example.test/x to sign in" }, { event: "done", data: "1" }] as Arrived[]);
  login()[0].end();
  await settle();
  expect(sends()).toEqual([]);
  await signInAndResend("l");
  login()[1].events([{ event: "done", data: 0 }] as Arrived[]);
  login()[1].end();
  await settle();
  expect(sends()).toEqual(["m1-r1"]);
});

it("a message another screen sent is never answered with an older one", async () => {
  store.setState((s) => ({ lanes: { l: { ...s.lanes.l, acceptedId: "from-a-phone" } } }));
  expect(await resend("l")).toBe(false);
  expect(sends()).toEqual([]);
});

it("what is queued waits behind a message that needs a sign-in", () => {
  const conv = applyFrames({ turns: [] }, [{ op: "open", turn: "t", prompt: "make a page" }, { op: "failure", turn: "t", kind: "authentication_failed", message: "401", history: false }, { op: "close", turn: "t", reason: "failed" }]);
  expect(awaitsSignIn({ ...store.getState().lanes.l, conv })).toBe(true);
  expect(awaitsSignIn(store.getState().lanes.l)).toBe(false);
});

it("a newer message cancels the automatic resend", async () => {
  await signInAndResend("l");
  store.setState((s) => ({ lanes: { l: { ...s.lanes.l, sent: { ...sent, id: "m2" } } } }));
  login()[0].events([{ event: "done", data: "0" }] as Arrived[]);
  login()[0].end();
  await settle();
  expect(sends()).toEqual([]);
});
