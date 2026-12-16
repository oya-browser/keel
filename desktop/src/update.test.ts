// Update retries retain their ordering and identify the branded app in recovery messages.
import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({ check: vi.fn(), invoke: vi.fn(), relaunch: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: mocks.check }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
// The recovery sentence differs by OS; these tests pin the macOS one wherever they run.
vi.mock("./keys", () => ({ MAC: true }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: mocks.relaunch }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));

beforeEach(() => { vi.resetModules(); vi.resetAllMocks(); });

it("downloads once, then stops agents, installs and relaunches only on request", async () => {
  const order: string[] = [];
  const download = vi.fn(async () => { order.push("download"); });
  const install = vi.fn(async () => { order.push("install"); });
  mocks.check.mockResolvedValue({ version: "9.0.0", download, install });
  mocks.invoke.mockImplementation(async (command: string) => { if (command === "stop_all") order.push("stop"); });
  mocks.relaunch.mockImplementation(async () => { order.push("relaunch"); });
  const update = await import("./update");
  await update.check();
  await update.check();
  expect(mocks.check).toHaveBeenCalledTimes(1);
  expect(order).toEqual(["download"]);
  await Promise.all([update.restart(), update.restart(), update.check()]);
  expect(order).toEqual(["download", "stop", "install", "relaunch"]);
  expect(mocks.invoke).toHaveBeenCalledWith("stop_all");
});

it("a package install says a version is out and never downloads it", async () => {
  const download = vi.fn();
  mocks.check.mockResolvedValue({ version: "9.0.0", download, install: vi.fn() });
  mocks.invoke.mockImplementation(async (command: string) => (command === "self_update" ? false : undefined));
  const update = await import("./update");
  await update.check();
  expect(download).not.toHaveBeenCalled();
  function State() { return createElement("p", null, update.useUpdate().state); }
  expect(renderToStaticMarkup(createElement(State))).toContain("available");
  await update.restart();
  expect(mocks.invoke).not.toHaveBeenCalledWith("stop_all");
});

it("never stops agents or installs when the download failed", async () => {
  const install = vi.fn();
  mocks.check.mockResolvedValue({ version: "9.0.0", download: vi.fn().mockRejectedValue(new Error("offline")), install });
  const update = await import("./update");
  await update.check();
  await update.restart();
  expect(mocks.invoke).not.toHaveBeenCalledWith("stop_all");
  expect(install).not.toHaveBeenCalled();
});

it("allows a fresh check after installation fails, without relaunching", async () => {
  const install = vi.fn().mockRejectedValueOnce(new Error("read-only volume")).mockResolvedValue(undefined);
  mocks.check.mockResolvedValue({ version: "9.0.0", download: vi.fn(), install });
  const update = await import("./update");
  await update.check();
  await update.restart();
  expect(mocks.relaunch).not.toHaveBeenCalled();
  function Failure() {
    const state = update.useUpdate();
    return createElement("p", null, state.state === "failed" ? state.why : state.state);
  }
  expect(renderToStaticMarkup(createElement(Failure))).toContain("Move Oya Factory to Applications and try again.");
  await update.restart();
  expect(install).toHaveBeenCalledTimes(1);
  await update.check();
  await update.restart();
  expect(mocks.relaunch).toHaveBeenCalledTimes(1);
});

it("installing when lanes finish waits for every lane to stay idle, and never interrupts one", async () => {
  vi.useFakeTimers();
  try {
    const install = vi.fn(async () => {});
    mocks.check.mockResolvedValue({ version: "9.0.0", download: vi.fn(async () => {}), install });
    const update = await import("./update");
    await update.check();
    let busy = 2;
    let poke = () => {};
    update.installWhenIdle(() => busy, (l) => ((poke = l), () => {}));
    vi.advanceTimersByTime(update.QUIET_MS * 3);
    expect(install).not.toHaveBeenCalled();
    busy = 0; poke();
    vi.advanceTimersByTime(update.QUIET_MS - 1);
    busy = 1; poke();
    vi.advanceTimersByTime(update.QUIET_MS * 2);
    expect(install).not.toHaveBeenCalled();
    busy = 0; poke(); poke(); poke();
    await vi.advanceTimersByTimeAsync(update.QUIET_MS);
    vi.useRealTimers();
    await vi.waitFor(() => expect(mocks.relaunch).toHaveBeenCalledTimes(1));
    expect(install).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { phase: "busy", busy: 1, blocked: false },
  { phase: "counting down with storage blocked", busy: 0, blocked: true },
])("skipping while $phase cancels automatic installation but allows manual restart", async ({ busy, blocked }) => {
  vi.useFakeTimers();
  const setItem = vi.fn(() => { if (blocked) throw new Error("Storage disabled"); });
  vi.stubGlobal("localStorage", { setItem });
  try {
    const install = vi.fn(async () => {});
    const unsubscribe = vi.fn();
    const version = "9.0.0";
    mocks.check.mockResolvedValue({ version, download: vi.fn(), install });
    const update = await import("./update");
    await update.check();
    update.installWhenIdle(() => busy, () => unsubscribe);
    update.skipVersion(version);
    expect(setItem).toHaveBeenCalledWith(update.SKIP, version);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(update.QUIET_MS * 2);
    expect(install).not.toHaveBeenCalled();
    expect(mocks.relaunch).not.toHaveBeenCalled();
    await update.restart();
    expect(install).toHaveBeenCalledTimes(1);
    expect(mocks.relaunch).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("don't wait leaves the update downloaded and offered", async () => {
  vi.useFakeTimers();
  try {
    const install = vi.fn(async () => {});
    mocks.check.mockResolvedValue({ version: "9.0.0", download: vi.fn(async () => {}), install });
    const update = await import("./update");
    await update.check();
    const unsubscribe = vi.fn();
    update.installWhenIdle(() => 1, () => unsubscribe);
    update.stopWaiting();
    await vi.advanceTimersByTimeAsync(update.QUIET_MS * 2);
    expect(unsubscribe).toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
