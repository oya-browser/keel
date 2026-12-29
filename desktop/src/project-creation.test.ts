// Check destination previews and project handoff with an isolated native shell.
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { HttpError, postOnce } from "./api";
const shell = vi.hoisted(() => ({ openProject: vi.fn(), setState: vi.fn() }));
vi.mock("./store", () => ({ useStore: { getState: () => shell, setState: shell.setState } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./telemetry", () => ({ report: vi.fn() }));
const tool = vi.hoisted(() => vi.fn());
vi.mock("./tools", () => ({ ensureTool: tool, MissingGit: class extends Error {} }));
import { projectActions, projectDestination, projectName, projectScratch } from "./project-creation";
it("preserves Windows home paths, spaces and Unicode", () => {
  expect(projectDestination("C:\\Users\\A Person\\Dev\\KeelWorkspace", "backend")).toBe("C:\\Users\\A Person\\Dev\\KeelWorkspace\\backend");
  expect(projectDestination("\\\\server\\日本語\\", "frontend")).toBe("\\\\server\\日本語\\frontend");
});
it("preserves macOS paths and avoids duplicate separators", () => {
  expect(projectDestination("/Users/a/Dev/KeelWorkspace/", " demo ")).toBe("/Users/a/Dev/KeelWorkspace/demo");
});

const path = "/projects/demo";
function setup() {
  vi.resetAllMocks();
  tool.mockResolvedValue(undefined);
  vi.mocked(invoke).mockResolvedValue({ port: 1234, token: "fixture" }).mockResolvedValueOnce("/scratch");
  const ui = { active: () => true, setBusy: vi.fn(), setDoing: vi.fn(), setCreated: vi.fn(), setError: vi.fn() };
  return { ui, make: vi.fn().mockResolvedValue({ path }), ...projectActions(ui) };
}

it("combines simultaneous submissions and retries opening without another clone", async () => {
  const { ui, run, reopen, make } = setup();
  vi.mocked(invoke).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("native open failed"));
  const reject = vi.fn();
  await Promise.all([run("repo", make, reject), run("repo", make, reject)]);
  expect(ui.setCreated).toHaveBeenCalledWith(path);
  expect(ui.setError).toHaveBeenLastCalledWith("Couldn’t open project.");
  expect(reject).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith("close_project", { path: "/scratch" });
  await run("repo", make, reject);
  await Promise.all([reopen(), reopen()]);
  expect(make).toHaveBeenCalledOnce();
  expect(shell.openProject.mock.calls).toEqual([[path]]);
  expect(shell.setState).toHaveBeenCalledWith({ creating: false });
});

it("allows a new attempt after a failed checkout without opening a missing folder", async () => {
  const { run, reopen, make } = setup();
  const reject = vi.fn();
  make.mockRejectedValueOnce("denied");
  await run("repo", make, reject);
  await reopen();
  expect(reject).toHaveBeenCalledWith("denied");
  expect(shell.openProject).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValueOnce("/second");
  await run("repo", make, reject);
  expect(shell.openProject.mock.calls).toEqual([[path]]);
});

it("releases scratch and skips checkout if the user leaves during startup", async () => {
  const { make } = setup();
  let active = true;
  const action = projectActions({ active: () => active, setBusy: vi.fn(), setDoing: vi.fn(), setCreated: vi.fn(), setError: vi.fn() });
  const pending = action.run("repo", make);
  active = false;
  await pending;
  expect(make).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith("close_project", { path: "/scratch" });
});

it("a computer that cannot get Git still makes a project, and says so for a clone", async () => {
  const { run, make } = setup();
  const reject = vi.fn();
  tool.mockRejectedValue(new Error("no connection"));
  await run("repo", make, reject);
  expect(reject.mock.calls[0][0].message).toBe("no connection");
  expect(make).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValueOnce("/scratch");
  await run("create", make);
  expect(make).toHaveBeenCalledOnce();
});

it("closes the scratch project when the daemon fails to start", async () => {
  setup();
  vi.mocked(invoke).mockRejectedValueOnce("startup");
  await expect(projectScratch()).rejects.toBe("startup");
  expect(invoke).toHaveBeenLastCalledWith("close_project", { path: "/scratch" });
});

it("reuses the checkout key across scratch daemons when the first success response was lost", async () => {
  const { run } = setup();
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError("lost")).mockResolvedValueOnce(Response.json({ path }));
  vi.stubGlobal("fetch", fetch);
  const url = "https://github.com/example/demo.git";
  const clone = (ep: { port: number; token: string }, key: string) =>
    postOnce<{ path: string }>(ep, "/api/github/clone", { clone_url: url, name: "demo", parent: "/projects" }, key);
  try {
    await run(url, clone, vi.fn());
    expect(shell.openProject).not.toHaveBeenCalled();
    vi.mocked(invoke).mockResolvedValueOnce("/next").mockResolvedValueOnce({ port: 4321, token: "next" });
    await run(url, clone, vi.fn());
    const keys = fetch.mock.calls.map(([, init]) => init.headers["Idempotency-Key"]);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(shell.openProject.mock.calls).toEqual([[path]]);
  } finally { vi.unstubAllGlobals(); }
});

it("replaces the operation key after a confirmed rejection or a different location", async () => {
  const { run, resetOperation, make } = setup();
  make.mockRejectedValueOnce(new HttpError("denied", 400)).mockRejectedValueOnce(new TypeError("lost"));
  await run("repo", make, vi.fn(), "/first");
  await run("repo", make, vi.fn(), "/first");
  resetOperation();
  await run("repo", make, vi.fn(), "/second");
  expect(new Set(make.mock.calls.map(([, key]) => key)).size).toBe(3);
});

it("retains a lost checkout reply through template edits and returning to the same folder", async () => {
  const { run, resetOperation, make } = setup();
  make.mockRejectedValue(new TypeError("lost"));
  await run("repo", make, vi.fn(), "/first");
  resetOperation();
  await run("create", make, undefined, "/first");
  resetOperation();
  await run("create", make, undefined, "/first");
  await run("repo", make, vi.fn(), "/other");
  resetOperation();
  await run("repo", make, vi.fn(), "/first");
  const [original, before, after, other, resumed] = make.mock.calls.map(([, key]) => key);
  expect(before).not.toBe(after);
  expect(original).not.toBe(other);
  expect(original).toBe(resumed);
});

it("turns a typed name with spaces or capitals into one the daemon takes", () => {
  expect(projectName("My Cool App")).toBe("my-cool-app");
  expect(projectName("shop_front  v2")).toBe("shop-front-v2");
});
