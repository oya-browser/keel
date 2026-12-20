// Errors and usage events from the page, handed to the shell (telemetry.rs), which owns both SDKs,
// the switches and the redaction. No SDK in the bundle. Events are verbs with counts and enum-like
// strings — never a prompt, a path, a branch or a repository name.
import { invoke } from "@tauri-apps/api/core";

type Props = Record<string, string | number | boolean | undefined>;
type BundleLocation = { asset: string; line: number; column: number };
const PACKAGED_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]);

/** Strip the origin before IPC. The shell verifies the remaining name against this build. */
function bundleLocation(event: ErrorEvent): BundleLocation | undefined {
  const { protocol, host } = window.location;
  const origin = `${protocol}//${host}`;
  const prefix = `${origin}/assets/`;
  if (!PACKAGED_ORIGINS.has(origin) || typeof event.filename !== "string" || !event.filename.startsWith(prefix)) return;
  const asset = event.filename.slice(prefix.length);
  if (!/^[\w-]+(?:\.[\w-]+)*\.js$/.test(asset)) return;
  const { lineno: line, colno: column } = event;
  if (![line, column].every((n) => Number.isSafeInteger(n) && n > 0)) return;
  return { asset, line, column };
}

export interface TelemetryStatus { crashes: boolean; usage: boolean; sentry: boolean; posthog: boolean }

const clean = (p: Props) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));

/** A usage event (PostHog). Never throws, never waits. */
export function track(event: string, props: Props = {}): void {
  void invoke("telemetry_track", { event, props: clean(props) }).catch(() => {});
}

/** An error or warning (Sentry). The shell redacts the message and stack before sending. */
export function report(error: unknown, tags: Props = {}, level: "error" | "warning" = "error", location?: BundleLocation): void {
  const e = error instanceof Error ? error : undefined;
  const message = e ? `${e.name}: ${e.message}` : String(error);
  void invoke("telemetry_report", { level, message, stack: e?.stack ?? null, tags: clean(tags), location }).catch(() => {});
}

export const telemetryStatus = () => invoke<TelemetryStatus>("telemetry_status");
export const setTelemetry = (crashes: boolean, usage: boolean) => invoke<TelemetryStatus>("telemetry_set", { crashes, usage });

/** Desktop reporting is a separate explicit choice, including on builds without analytics keys. */
export const activityStatus = () => invoke<boolean>("activity_status");

/** Only the shell can create or discard the reporting identity and unsent days. */
export const setActivity = (enabled: boolean) => invoke<boolean>("activity_set", { enabled });

/**
 * Messages the browser raises that are not failures. A ResizeObserver whose layout settles over
 * two frames rather than one is told so as an "error" event, and nothing is lost: the observer is
 * called again on the next frame. Reported, it reads as a crash in the page that never happened.
 */
const NOT_FAILURES = [/^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/];

/** Whether an uncaught error is one worth reporting. */
export function worthReporting(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return !NOT_FAILURES.some((pattern) => pattern.test(text));
}

/** Every uncaught error and unhandled rejection in the page, once per distinct message per session. */
export function watchErrors(): void {
  const sent = new Set<string>();
  const once = (error: unknown, kind: string, source?: ErrorEvent) => {
    const key = error instanceof Error ? error.message : String(error);
    if (!worthReporting(error) || sent.has(key) || sent.size > 50) return;
    sent.add(key);
    report(error, { kind }, "error", source && bundleLocation(source));
  };
  window.addEventListener("error", (e) => once(e.error ?? e.message, "uncaught", e));
  window.addEventListener("unhandledrejection", (e) => once(e.reason, "unhandled-rejection"));
}

/// What counts as an error on screen: every alert, every `.error`, every error banner — except
/// inside `data-not-ours`, which marks what is not Keel failing: the person's own project (its
/// checks), an agent signed out, or a hint about what they are typing into a form.
const SHOWN = '[role="alert"], .error, .banner-line.error, .review-error, .context-error';
/// How often the page is looked over for new errors — rare enough to cost nothing per frame.
const SHOWN_EVERY_MS = 1000;
/// Distinct errors reported per session before the page stops looking; a loop is one report.
const SHOWN_MAX = 100;

/**
 * Where on screen an element sits: the first class of it and up to two ancestors. Joined with
 * spaces, because the shell redacts any single word over 24 characters and `a>b>c` was one word:
 * the tag arrived as `<x>`.
 */
function place(el: Element): string {
  const names: string[] = [];
  for (let n: Element | null = el; n && names.length < 3; n = n.parentElement) {
    const c = typeof n.className === "string" ? n.className.split(/\s+/)[0] : "";
    if (c) names.unshift(c);
  }
  return names.join(" > ");
}

/** An error's words without its controls: "Dismiss", "Fix it" and a labelled picker's options
 *  ("Browse in · Inside Oya Factory · Oya Browser") are not part of the message. */
function said(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll("button, select, input, textarea, label").forEach((b) => b.remove());
  return copy.textContent ?? "";
}

/**
 * Every error a person is shown — "Couldn't update the team", a failed folder, a turn that
 * stopped — reported once per distinct text per session, wherever it is drawn. One watcher on
 * what is rendered, rather than a call in every component that shows one, so a new error
 * message is covered the day it is written.
 */
export function watchShownErrors(): void {
  const sent = new Set<string>();
  let queued = false;
  const scan = () => {
    queued = false;
    for (const el of document.querySelectorAll(SHOWN)) {
      if (el.closest("[data-not-ours]")) continue;
      const text = said(el).trim().replace(/\s+/g, " ").slice(0, 500);
      if (!text || sent.has(text) || sent.size >= SHOWN_MAX) continue;
      sent.add(text);
      report(text, { kind: "shown", shown_in: place(el) });
    }
  };
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    setTimeout(scan, SHOWN_EVERY_MS);
  }).observe(document.body, {
    childList: true, subtree: true, characterData: true,
    // A different failure can replace a marked warning without changing its text.
    attributes: true, attributeFilter: ["data-not-ours"],
  });
}
