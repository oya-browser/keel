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
const modelWarning = "There's an issue with the selected model (astr). It may not exist or you may not have access to it.";
const pageTimeout = "localhost did not finish loading within 30 s.";

function alert(textContent: string, marked: boolean) {
  return {
    className: "error",
    marked,
    closest(selector: string) { return selector === "[data-not-ours]" && this.marked; },
    cloneNode: () => ({ textContent, querySelectorAll: () => [] }),
  };
}

function watchAlerts(elements: ReturnType<typeof alert>[]) {
  vi.useFakeTimers();
  let changed: () => void;
  const observe = vi.fn();
  vi.stubGlobal("MutationObserver", class {
    constructor(callback: () => void) { changed = callback; }
    observe = observe;
  });
  vi.stubGlobal("document", { body: {}, querySelectorAll: () => elements });
  watchShownErrors();
  return { observe, scan() { changed(); vi.runOnlyPendingTimers(); } };
}

test.each([sleepWarning, modelWarning])("reports a neighbouring failure alongside the marked warning: %s", (warning) => {
  const { scan } = watchAlerts([alert(warning, true), alert("Failed", true), alert("API Error: Service unavailable", false)]);
  scan();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({
    message: "API Error: Service unavailable", tags: { kind: "shown", shown_in: "error" },
  }));
});

test.each([pageTimeout, modelWarning])("removing just the exclusion marker reports the same words once: %s", (message) => {
  const row = alert(message, true);
  const { observe, scan } = watchAlerts([row]);
  expect(observe).toHaveBeenCalledWith(document.body, expect.objectContaining({
    attributes: true, attributeFilter: ["data-not-ours"],
  }));
  scan();
  expect(invoke).not.toHaveBeenCalled();
  row.marked = false;
  scan();
  scan();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({
    message, tags: { kind: "shown", shown_in: "error" },
  }));
});

test.each([sleepWarning, modelWarning, pageTimeout])("an uncaught exception still reports the same text as a marked warning: %s", (message) => {
  start();
  window.dispatchEvent(Object.assign(new Event("error"), { error: new Error(message) }));
  expect(invoke).toHaveBeenCalledWith("telemetry_report", expect.objectContaining({
    message: `Error: ${message}`, tags: { kind: "uncaught" },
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
