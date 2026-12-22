// The card for a message whose agent is signed out: what each agent can do from here.
import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { applyFrames } from "../reduce";
import { useStore as store, type Agent, type Lane } from "../store";
import { SignInCard } from "./SignInCard";

vi.mock("../streams", () => ({ open: vi.fn() }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
const initial = store.getInitialState();
// Server rendering reads the initial state, so the lane is put there.
function card(agent: Agent, prompts: string[], unsure = false) {
  const conv = prompts.reduce((c, prompt, i) => applyFrames(c, [{ op: "open", turn: `t${i}`, prompt }, { op: "close", turn: `t${i}`, reason: "failed" }]), { turns: [] } as Lane["conv"]);
  initial.lanes = { l: { id: "l", project: "/r", title: "T", agent, known: false, isolated: false, jobs: [], queued: [], conv, running: false, loaded: true, pending: [], sent: { id: "m", prompt: prompts[0], mode: "acceptEdits" } } };
  return renderToStaticMarkup(<SignInCard lane="l" turn={0} unsure={unsure} />);
}
afterEach(() => { initial.lanes = {}; });

it.each([["claude", "Claude"], ["codex", "Codex"], ["antigravity", "Antigravity"], ["opencode", "OpenCode"]] as const)("%s offers its sign-in and the message again", (agent, name) => {
  const html = card(agent, ["hi"]);
  expect(html).toContain(`${name} is signed out on this computer. Your message is saved.`);
  expect(html).toContain(`Sign in to ${name}`);
  expect(html).toContain("Send it again");
  expect(html.includes("terminal below")).toBe(agent === "opencode");
});

it("a cause nobody named is not called a sign-out", () => {
  expect(card("antigravity", ["hi"], true)).toContain("Its sign-in may have expired, or its quota may be used up.");
});

it("an older message offers nothing to press", () => {
  expect(card("claude", ["hi", "hi"])).toBe('<p class="chat-signin muted">Message sent again below.</p>');
  expect(card("claude", ["hi", "other"])).not.toContain("<button");
});
