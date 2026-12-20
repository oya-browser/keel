// Replay native page events through the Browser tab and its agent response without a live webview.
import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { post } from "../api";
import { listenPages, onBrowser, setError } from "../browser";
import type { Lane } from "../store";
import { Browser } from "./Browser";

const fixture = vi.hoisted(() => ({ browserInstall: undefined as Lane["browserInstall"] }));
vi.mock("../store", () => ({
  useStore: (select: (s: { lanes: Record<string, typeof fixture> }) => unknown) => select({ lanes: { test: fixture } }),
}));
vi.mock("../browser-preference", () => ({
  useBrowserPreference: () => ({ value: { effective: { backend: "embedded" } } }),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../api", () => ({ post: vi.fn().mockResolvedValue(undefined) }));

listenPages();
const page = vi.mocked(listen).mock.calls.find(([name]) => name === "browser-page")![1];
const message = "localhost did not finish loading within 30 s.";
const timeout = { lane: "test", error: message, errorKind: "load-timeout" };
const emit = (payload: unknown) => page({ event: "browser-page", id: 1, payload });
const render = () => renderToStaticMarkup(<Browser lane="test" />);

afterEach(() => {
  fixture.browserInstall = undefined;
  setError("test");
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("keeps the native timeout visible and marks its status row for the shown-error watcher", () => {
  emit(timeout);
  const html = render();
  expect(html).toContain(message);
  expect(html).toMatch(/<div class="browser-status error"[^>]*data-not-ours="true"/);
  expect(html).toContain('role="status" aria-live="polite"');
});

it("reports an unmarked page failure even when it repeats the same words", () => {
  emit(timeout);
  emit({ lane: "test", error: message });
  expect(render()).toContain(message);
  expect(render()).not.toContain("data-not-ours");
});

it("clears the timeout on a manual retry and leaves its next command failure reportable", () => {
  emit(timeout);
  setError("test", undefined);
  expect(render()).not.toContain(message);
  setError("test", "The webview closed.");
  expect(render()).toContain("The webview closed.");
  expect(render()).not.toContain("data-not-ours");
});

it("shows installation progress as working after a timeout and reports only the installation failure", () => {
  emit(timeout);
  fixture.browserInstall = { line: "Preparing local test" };
  const progress = render();
  expect(progress).toContain("Preparing local test");
  expect(progress).toContain('class="browser-status working"');
  expect(progress).toContain('class="busy-dot"');
  expect(progress).not.toContain("data-not-ours");
  fixture.browserInstall = { done: true, error: "Installation failed." };
  const html = render();
  expect(html).toContain("Installation failed.");
  expect(html).toContain('class="browser-status error"');
  expect(html).not.toContain(message);
  expect(html).not.toContain("data-not-ours");
});

it("returns the failed open to the agent and clears the marker on its next request", async () => {
  vi.useFakeTimers();
  const endpoint = { port: 1, token: "test" };
  const open = (id: string) => onBrowser("/test", endpoint, () => true, {
    id, lane: "test", op: { op: "open", url: "http://localhost:5173/" },
  });
  const result = { ok: false, text: message, outcome: "failed" };
  vi.mocked(invoke).mockImplementationOnce(async () => { emit(timeout); return result; });
  await open("first");
  expect(post).toHaveBeenCalledWith(endpoint, "/api/browser/result", { id: "first", ...result });
  expect(render()).toContain('data-not-ours="true"');
  vi.mocked(invoke).mockResolvedValueOnce("Opened.");
  await open("retry");
  expect(render()).not.toContain(message);
  expect(render()).not.toContain("data-not-ours");
});
