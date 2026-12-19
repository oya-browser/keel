// What the page reports as a failure, and what it leaves out because nothing failed.
import { afterEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { watchErrors, watchShownErrors, worthReporting } from "./telemetry";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

const ORIGIN = "tauri://localhost";
const ASSET = "index-CefhfSOe.js";
const SCRIPT = `${ORIGIN}/assets/${ASSET}`;
const MESSAGE = "null is not an object (evaluating 'private.value')";

function start(origin = ORIGIN) {
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: new URL(origin) }));
  watchErrors();
}

function fail(filename: string, lineno = 1, colno = 654321) {
  window.dispatchEvent(Object.assign(new Event("error"), { error: new TypeError(MESSAGE), filename, lineno, colno }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const sleepWarning = "API Error: Your computer went to sleep mid-response. The response above may be incomplete.";

test("the shown-error watcher skips only marked elements and still reports a neighbouring failure", () => {
  vi.useFakeTimers();
  let changed: () => void;
  vi.stubGlobal("MutationObserver", class {
    constructor(callback: () => void) { changed = callback; }
    observe() {}
  });
  const alert = (textContent: string, marked: boolean) => ({
    className: "error",
    closest: (selector: string) => selector === "[data-not-ours]" && marked,
    cloneNode: () => ({ textContent, querySelectorAll: () => [] }),
  });
  const elements = [alert(sleepWarning, true), alert("Failed", true), alert("API Error: Service unavailable", false)];
  vi.stubGlobal("document", { body: {}, querySelectorAll: () => elements });
  watchShownErrors();
  changed!();
  vi.runOnlyPendingTimers();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({
    message: "API Error: Service unavailable", tags: { kind: "shown", shown_in: "error" },
  }));
});

test("an uncaught exception is still reported even if its text matches the sleep warning", () => {
  start();
  window.dispatchEvent(Object.assign(new Event("error"), { error: new Error(sleepWarning) }));
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({
    message: `Error: ${sleepWarning}`, tags: { kind: "uncaught" },
  }));
});

test.each([ORIGIN, "http://tauri.localhost", "https://tauri.localhost"])("keeps only the bundled position on %s", (origin) => {
  start(origin);
  fail(`${origin}/assets/${ASSET}`);
  fail(`${origin}/assets/${ASSET}`, 2);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({
    tags: { kind: "uncaught" }, message: `TypeError: ${MESSAGE}`,
    location: { asset: ASSET, line: 1, column: 654321 },
  }));
});

test.each([
  "", "file:///Users/person/private.js", "https://other.example/assets/index-abc.js",
  "tauri://localhost.evil/assets/index-abc.js", `${SCRIPT}?token=private`, `${SCRIPT}#fragment`,
  `${ORIGIN}/assets/../secret.js`, `${ORIGIN}/assets/other/script.js`,
])("drops unsafe location %s but still reports the error", (filename) => {
  start();
  fail(filename);
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({
    message: `TypeError: ${MESSAGE}`, location: undefined,
  }));
});

test("a development page cannot claim a packaged location", () => {
  start("http://localhost:1420");
  fail(SCRIPT);
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({ location: undefined }));
});

test.each([[0, 1], [1, 0], [1, -1], [1.5, 1]])("omits invalid coordinates %i, %i", (line, column) => {
  start();
  fail(SCRIPT, line, column);
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({ location: undefined }));
});

test("a rejected promise keeps its own kind without a script position", () => {
  start();
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("offline") }));
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({
    tags: { kind: "unhandled-rejection" }, location: undefined,
  }));
});

test("the browser's ResizeObserver notice is not reported as a crash", () => {
  expect(worthReporting("ResizeObserver loop completed with undelivered notifications.")).toBe(false);
  expect(worthReporting(new Error("ResizeObserver loop limit exceeded"))).toBe(false);
});

test("a real failure still is", () => {
  expect(worthReporting(new TypeError("Cannot read properties of undefined"))).toBe(true);
  expect(worthReporting("Load failed")).toBe(true);
});
