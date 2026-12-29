// The switch dialog distinguishes a normal exit, a fresh chat and a destructive retry.
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatSwitch } from "../terminal-chat";
import { ChatSwitchDialog } from "./ChatSwitchDialog";

const current = vi.hoisted(() => ({ chatSwitch: undefined as ChatSwitch | undefined }));
vi.mock("../store", () => ({ useStore: (read: (s: typeof current) => unknown) => read(current), agentName: () => "Codex" }));

function show(step: ChatSwitch["step"], extra: Partial<ChatSwitch> = {}) {
  current.chatSwitch = { step, agent: "codex", lane: "one", title: "Checkout", fresh: false, ...extra };
  return renderToStaticMarkup(<ChatSwitchDialog />);
}

it("names the lane and puts Cancel first before interrupting the CLI", () => {
  const html = show("confirm");
  expect(html).toContain("Codex terminal for “Checkout”");
  expect(html).toContain("Copy unsent text first");
  expect(html).toMatch(/<button>Cancel<\/button><button class="primary">Exit and switch/);
  expect(html).not.toContain("Force close");
});

it("warns about missing history at each decision", () => {
  expect(show("confirm", { fresh: true })).toContain("Start new chat");
  expect(show("force", { fresh: true })).toContain("can’t load this conversation’s history");
  expect(show("force")).toMatch(/may lose unsaved work.*Force close and switch/);
});

it("announces the wait with no second submit button", () => {
  const html = show("closing");
  expect(html).toContain('role="status">Closing terminal');
  expect(html.match(/<button/g)).toHaveLength(1);
});

it("offers retry only after failure and never offers force for a blocked lane", () => {
  expect(show("failed", { message: "Disconnected" })).toMatch(/role="alert">Disconnected.*Retry/);
  expect(show("blocked", { message: "Resolve the pending message first." })).not.toMatch(/Force|Retry/);
});
