// One press of Start: what is missing is installed, a signed-out agent is signed in, then it opens.
import { beforeEach, expect, it, vi } from "vitest";
import type { Arrived } from "./stream.worker";

const get = vi.hoisted(() => vi.fn());
const streams = vi.hoisted(() => ({ asked: [] as string[], replies: {} as Record<string, unknown[]> }));
vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), get }));
vi.mock("./streams", () => ({ open: vi.fn((url: string, _t: string, events: (e: Arrived[]) => void, end: (error?: string) => void) => {
  const step = url.includes("/install") ? "install" : "login";
  streams.asked.push(step);
  queueMicrotask(() => { events(streams.replies[step] as Arrived[]); end(); });
  return { close: vi.fn() };
}) }));

import { left, setUp, type Setup } from "./start-setup";

const ep = { port: 1, token: "t" };
const agent = (over: object) => ({ id: "codex", installed: true, signed_in: true, can_sign_in: true, ...over });
const done = { event: "done", data: "0" };
beforeEach(() => { streams.asked = []; streams.replies = { install: [done], login: [done] }; });

it("only what is left is done", async () => {
  get.mockResolvedValue([agent({})]);
  await setUp(ep, "codex", () => {}, () => {});
  expect(streams.asked).toEqual(["install"]);
  get.mockResolvedValue([agent({ signed_in: false })]);
  await setUp(ep, "codex", () => {}, () => {});
  expect(streams.asked).toEqual(["install", "install", "login"]);
});

it("says each step, and offers the page to sign in on", async () => {
  get.mockResolvedValue([agent({ signed_in: false })]);
  streams.replies = { install: [{ event: "doing", data: "Installing Codex…" }, done], login: [{ event: "line", data: "Open https://auth.example/x to sign in" }, done] };
  const said: Setup[] = [];
  await setUp(ep, "codex", (s) => said.push(s), () => {});
  expect(said.map((s) => s.doing)).toEqual(["Installing Codex…", "Finish signing in to Codex in your browser.", "Finish signing in to Codex in your browser."]);
  expect(said.at(-1)?.page).toBe("https://auth.example/x");
});

it("a failed install stops there, in the daemon's words", async () => {
  streams.replies = { install: [{ event: "fatal", data: "Couldn't install Git: no connection." }] };
  await expect(setUp(ep, "codex", () => {}, () => {})).rejects.toThrow("Couldn't install Git: no connection.");
  expect(streams.asked).toEqual(["install"]);
});

it("an agent that only signs in when it runs is ready once installed", () => {
  expect(left({ id: "opencode", installed: true, signed_in: null, can_sign_in: false })).toBe("nothing");
  expect(left(undefined)).toBeUndefined();
});
