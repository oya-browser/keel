// Exercise the scratch daemon, account discovery and browser-login lifecycle without credentials.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { projectScratch } from "../project-creation";
import { open } from "../streams";
import { report } from "../telemetry";
import { SIGN_IN_TIMEOUT_MS } from "./constants";
import { discover, signIn } from "./session";

vi.mock("../project-creation", () => ({ projectScratch: vi.fn() }));
vi.mock("../streams", () => ({ open: vi.fn() }));
vi.mock("../telemetry", () => ({ report: vi.fn() }));

const done = vi.fn(), close = vi.fn(), code = vi.fn(), finish = vi.fn();
const scratch = { ep: { port: 51920, token: "fixture" }, done };
const tools = vi.fn(), picker = vi.fn();
const local = { git: true, gh: false, platform: "linux" };
const flush = () => vi.advanceTimersByTimeAsync(0);
const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetch);
  vi.mocked(projectScratch).mockResolvedValue(scratch);
  vi.mocked(open).mockReturnValue({ close });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("shows Git readiness before the list and ignores a late account response on departure", async () => {
  let reply!: (response: Response) => void;
  fetch.mockImplementation(async (url) => String(url).endsWith("/readiness") ?
    Response.json(local) : new Promise<Response>((resolve) => { reply = resolve; }));
  const cancel = discover(tools, picker);
  await flush();
  expect(tools).toHaveBeenCalledWith(local);
  expect(done).not.toHaveBeenCalled();
  cancel();
  expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
  reply(Response.json([]));
  await flush();
  expect(picker).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledTimes(1);
});

it("a closed scratch daemon during cancellation is not a connectivity incident", async () => {
  fetch.mockImplementation((_url, opts) => new Promise((_resolve, reject) => {
    opts?.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
  }));
  const cancel = discover(tools, picker);
  await flush();
  cancel();
  await flush();
  expect(report).not.toHaveBeenCalled();
  expect(tools).not.toHaveBeenCalled();
  expect(picker).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledTimes(1);
});

it("reports signing in separately from a missing CLI and releases a finished visit once", async () => {
  fetch.mockResolvedValueOnce(Response.json(local)).mockResolvedValueOnce(new Response("sign-in", { status: 400 }));
  const cancel = discover(tools, picker);
  await flush();
  expect(tools).toHaveBeenCalledWith(local);
  expect(picker).toHaveBeenCalledWith("sign-in");
  expect(done).toHaveBeenCalledOnce();
  cancel();
  expect(done).toHaveBeenCalledOnce();
});

it("cancelling before startup releases the late daemon without starting a login or fetch", async () => {
  signIn(code, installing, finish)();
  discover(tools, picker)();
  await flush();
  expect(done).toHaveBeenCalledTimes(2);
  expect(open).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});

const installing = vi.fn();
/** The GitHub CLI is there already, so the sign-in opens next. */
async function installed() {
  await flush();
  const [url, , events, end] = vi.mocked(open).mock.calls[0];
  expect(url).toContain("/api/coding-agents/install?id=gh");
  events([{ event: "done", data: "0" }]);
  end();
  await flush();
}

it("leaving during the GitHub CLI install stops it and starts no sign-in", async () => {
  const cancel = signIn(code, installing, finish);
  await flush();
  const [, , events, end] = vi.mocked(open).mock.calls[0];
  events([{ event: "doing", data: "Installing GitHub CLI…" }]);
  expect(installing).toHaveBeenLastCalledWith("Installing GitHub CLI…");
  cancel();
  expect(close).toHaveBeenCalledOnce();
  end();
  await flush();
  expect(open).toHaveBeenCalledOnce();
  expect(finish).not.toHaveBeenCalled();
});

it("exposes only a device code and refreshes only after a successful clean exit", async () => {
  signIn(code, installing, finish);
  await installed();
  const [url, token, events, end] = vi.mocked(open).mock.calls[1];
  expect(url).toBe("http://127.0.0.1:51920/api/cli/login?id=gh");
  expect(token).toBe(scratch.ep.token);
  events([
    { event: "line", data: "https://unexpected.example/ABCD-1234" },
    { event: "line", data: "one-time code: AAAA-BBBB other text" },
    { event: "line", data: "! First copy your one-time code: TEST-ONLY" },
    { event: "done", data: "0" },
  ]);
  expect(code.mock.calls).toEqual([["TEST-ONLY"]]);
  expect(finish).not.toHaveBeenCalled();
  end();
  expect(finish.mock.calls).toEqual([[true]]);
  expect(done).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["timeout", "cancel", "fatal", "nonzero", "disconnect", "no exit"])(
  "ends login and ignores stale events on %s", async (reason) => {
    const cancel = signIn(code, installing, finish);
    await installed();
    const [, , events, end] = vi.mocked(open).mock.calls[1];
    if (reason === "timeout") await vi.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT_MS);
    if (reason === "cancel") cancel();
    if (reason === "fatal") events([{ event: "fatal", data: "sensitive output" }]);
    if (reason === "nonzero") events([{ event: "done", data: "1" }]);
    if (reason === "disconnect") events([{ event: "done", data: "0" }]);
    end(reason === "disconnect" ? "lost" : undefined);
    events([{ event: "line", data: "one-time code: LATE-CODE" }, { event: "done", data: "0" }]);
    end();
    expect(code).not.toHaveBeenCalled();
    expect(finish.mock.calls).toEqual(reason === "cancel" ? [] : [[false]]);
    expect(close).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("shows the code when the CLI has copied it itself, which is how newer versions word it", async () => {
  signIn(code, installing, finish);
  await installed();
  const [, , events] = vi.mocked(open).mock.calls[1];
  events([{ event: "line", data: "! One-time code (TEST-ONLY) copied to clipboard" }, { event: "line", data: "One-time code (AAAA-BBBB) and more" }]);
  expect(code.mock.calls).toEqual([["TEST-ONLY"]]);
});
