// Render the same saved call frames as a desktop lane without a native host or a real scroller.
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { MAX_ACTIVITY_PREVIEW } from "../chat-constants";
import { applyFact, applyFrames } from "../reduce";
import type { Lane } from "../store";
import { Chat } from "./Chat";
import { Composer } from "./Composer";
import { TurnView } from "./Turn";

const fixture = vi.hoisted(() => ({ lanes: {} as Record<string, Lane>, projects: {}, inspect: false }));
// Drive the same disclosure action as the button during server rendering, without a DOM.
vi.mock("./chat-rows", async (load) => {
  const actual = await load<typeof import("./chat-rows")>();
  return { ...actual, useChatRows(...args: Parameters<typeof actual.useChatRows>) {
    const view = actual.useChatRows(...args);
    const closed = view.rows.find((row) => row.run && !row.run.open);
    if (fixture.inspect && closed) view.disclose(closed.key, true);
    return view;
  } };
});
vi.mock("../store", () => ({
  AGENT_NAME: { codex: "Codex", claude: "Claude Code" }, JOB_PREFIX: "Background job ", rememberedCommands: () => [], oneShot: () => false,
  useStore: (select: (state: typeof fixture) => unknown) => select(fixture),
}));
vi.mock("../streams", () => ({ open: vi.fn() }));
vi.mock("./PreReview", () => ({ LaneDock: () => null }));
vi.mock("./StatusBar", () => import("../activity"));
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent }: { data: { key: string }[]; itemContent: (index: number, row: unknown) => ReactNode }) =>
    data.map((row, index) => <div key={row.key}>{itemContent(index, row)}</div>),
}));

beforeEach(() => {
  fixture.inspect = false;
  fixture.lanes = {};
  const conv = applyFrames({ turns: [] }, [
    { op: "open", turn: "t", prompt: "Review this" },
    { op: "call", turn: "t", id: "cmd", tool: "Bash", input: { command: "/bin/zsh -lc 'pnpm test'" }, subject: "pnpm" },
  ]);
  fixture.lanes.chat = {
    id: "chat", project: "/fixture", title: "Chat", interface: "chat", agent: "codex", known: false,
    isolated: false, jobs: [], queued: [], conv, running: true, managed: true, loaded: true, pending: [],
  };
});

const renderChat = () => renderToStaticMarkup(<Chat lane="chat" />);

it.each(["codex", "claude", "antigravity"] as const)("keeps a mixed %s run in one disclosure live and on replay", (agent) => {
  const lane = fixture.lanes.chat;
  lane.agent = agent;
  const calls = Array.from({ length: 19 }, (_, i) => [
    { op: "call", turn: "t", id: `c${i}`, tool: "Bash", input: { command: `step-${i}` } },
    ...(i === 18 ? [] : [{ op: "result", turn: "t", id: `c${i}`, state: i < 3 ? "failed" : "ok" }]),
  ]).flat();
  const frames = [{ op: "open", turn: "t", prompt: "Check" }, ...calls];
  lane.conv = applyFrames(lane.conv, frames);
  const live = renderChat();
  expect(live).toMatch(/aria-expanded="false".*19 tool calls.*1 running.*3 failed.*step-18/);
  expect(live).not.toMatch(/<details|step-0|Succeeded/);
  lane.conv = applyFrames(lane.conv, [...frames, { op: "close", turn: "t", reason: "interrupted" }]);
  expect(renderChat()).toMatch(/19 tool calls.*3 failed.*1 stopped/);
  fixture.inspect = true;
  const open = renderChat();
  expect(open).toMatch(/aria-expanded="true".*step-0.*Failed.*step-17.*Succeeded.*step-18.*Stopped/);
  expect(open.match(/<details>/g)).toHaveLength(19);
});

it("shows success only after every call succeeded", () => {
  const lane = fixture.lanes.chat;
  lane.conv = applyFrames(lane.conv, [
    { op: "call", turn: "t", id: "other", tool: "Read", subject: "README.md" },
    { op: "result", turn: "t", id: "cmd", state: "ok" },
  ]);
  expect(renderChat()).not.toContain("Succeeded");
  lane.conv = applyFrames(lane.conv, [{ op: "result", turn: "t", id: "other", state: "ok" }]);
  expect(renderChat()).toMatch(/2 tool calls.*Succeeded/);
});

function endTurn(reason = "done") {
  const lane = fixture.lanes.chat;
  lane.running = false;
  lane.conv = applyFrames(lane.conv, [{ op: "close", turn: "t", reason }]);
}

function fact(kind: string, fields: Record<string, unknown>) {
  const lane = fixture.lanes.chat;
  lane.conv = applyFact(lane.conv, { turn: "t", kind, ...fields });
}

it.each([["running", "Running"], ["failed", "Failed"], ["interrupted", "Stopped"], ["ok", "Succeeded"]])(
  "a %s command has a compact, keyboard-expandable summary with an accessible outcome", (state, label) => {
    const lane = fixture.lanes.chat;
    lane.conv = applyFrames(lane.conv, [{ op: "result", turn: "t", id: "cmd", state, output: "Full output" }]);
    const html = renderChat();
    expect(html).toMatch(/<details><summary>.*pnpm test.*<\/summary>/);
    expect(html).toContain(label);
    expect(html).not.toContain("/bin/zsh");
    expect(html).not.toContain("Full output");
  },
);

it("limits command and child previews while keeping the full command available", () => {
  const lane = fixture.lanes.chat;
  const command = "x".repeat(MAX_ACTIVITY_PREVIEW - 1) + "🟢" + "z".repeat(100_000);
  lane.conv = applyFrames(lane.conv, [
    { op: "call", turn: "t", id: "long", tool: "Bash", input: { command } },
    { op: "call", turn: "t", id: "child", tool: "Bash", parent: "cmd", input: { command } },
  ]);
  const preview = "x".repeat(MAX_ACTIVITY_PREVIEW - 1) + "…";
  expect(renderChat().match(/x+…/g)).toEqual([preview]);
  fixture.inspect = true;
  expect(renderChat().match(/x+…/g)).toEqual([preview, preview, preview]);
  expect(lane.conv.turns[0].calls.long.input?.command).toBe(command);
});

it("shows the file count and actions only as the corresponding facts arrive", () => {
  fact("turn.started", { snapshot: "tree" });
  endTurn();
  const quiet = renderChat();
  expect(quiet).toContain("Done");
  expect(quiet).not.toMatch(/files? changed|See changes|Undo/);
  fact("turn.files", { files: Array.from({ length: 36 }, (_, i) => `src/${i}.ts`) });
  expect(renderChat()).toMatch(/Done.*36 files changed.*<button[^>]*>See changes.*<button[^>]*aria-label="Undo this change".*>Undo</);
});

it("offers review without Undo when a changed file has no snapshot", () => {
  endTurn();
  fact("turn.files", { files: ["README.md"] });
  const html = renderChat();
  expect(html).toMatch(/1 file changed.*See changes/);
  expect(html).not.toContain("Undo");
});

it("disables Undo when another lane writes to this checkout", () => {
  endTurn();
  fact("turn.started", { snapshot: "tree" });
  fact("turn.files", { files: ["README.md"] });
  fixture.lanes.other = { ...fixture.lanes.chat, id: "other", running: true };
  expect(renderChat()).toMatch(/<button[^>]*disabled[^>]*aria-label="Undo this change"/);
});

it("replaces Done while checks are running and offers recovery on failure", () => {
  endTurn();
  fact("turn.gate", { status: "running" });
  expect(renderChat()).toContain("Checking your changes");
  expect(renderChat()).not.toContain("Done");
  fact("turn.gate", { status: "failed" });
  expect(renderChat()).toMatch(/Fix it.*Checks failed/);
  expect(renderChat()).not.toContain("Done");
});

it("retains duration, checks and save details", () => {
  endTurn();
  fact("turn.gate", { status: "passed" });
  fact("turn.ended", { ms: 12000 });
  fact("turn.shared", { reason: "shared checkout" });
  expect(renderChat()).toMatch(/Checks passed.*in 12s.*Not saved: shared checkout/);
  fact("turn.commit", { sha: "abc" });
  expect(renderChat()).toMatch(/Checks passed.*Saved/);
});

it.each([["failed", "Failed"], ["stopped", "Stopped"], ["interrupted", "Stopped"], ["unknown", "unknown"]])(
  "a %s turn without a failure message is not presented as a success", (reason, label) => {
    endTurn(reason);
    expect(renderChat()).toContain(label);
    expect(renderChat()).not.toContain("Done");
  },
);

it("keeps sign-in recovery without a duplicate failure footer", () => {
  const lane = fixture.lanes.chat;
  lane.conv = applyFrames(lane.conv, [{ op: "failure", turn: "t", message: "You are not signed in. Run codex login" }]);
  endTurn("failed");
  expect(renderChat()).toContain("Sign in to Codex");
  expect(renderChat()).not.toContain("chat-turn-meta");
});

const sleepWarning = "API Error: Your computer went to sleep mid-response. The response above may be incomplete.";
const modelWarning = "There's an issue with the selected model (astr). It may not exist or you may not have access to it.";

function failAfterPartial(messages: string[], history = false) {
  const lane = fixture.lanes.chat;
  lane.agent = "claude";
  lane.conv = applyFrames(lane.conv, [
    { op: "text", turn: "t", step: "reply", kind: "say", append: "A partial reply" },
    ...messages.map((message, i) => ({ op: "failure", turn: "t", message, kind: i ? "run" : "api", history })),
  ]);
  endTurn("failed");
}

it.each([sleepWarning, modelWarning])("keeps a repeated warning and Failed visible without reporting either: %s", (warning) => {
  failAfterPartial([warning, warning]);
  const text = renderToStaticMarkup(<>{warning}</>);
  const chat = renderChat();
  expect(chat).toContain("A partial reply");
  expect(chat.split(text)).toHaveLength(2);
  expect(chat).toContain(`<p role="alert" class="error" data-not-ours="true">${text}</p>`);
  expect(chat).toMatch(/class="chat-outcome error" data-not-ours[^>]*>.*Failed<\/strong>/);
  const turns = renderToStaticMarkup(<TurnView lane="chat" index={0} />);
  expect(turns.split(`class="note error" data-not-ours="true">${text}`)).toHaveLength(3);
});

it("excludes Failed when a model warning and a sleep warning explain the whole failure", () => {
  failAfterPartial([modelWarning, sleepWarning]);
  expect(renderChat()).toMatch(/class="chat-outcome error" data-not-ours[^>]*>.*Failed<\/strong>/);
});

it.each([sleepWarning, modelWarning])("keeps another API failure and the mixed outcome reportable alongside %s", (warning) => {
  failAfterPartial([warning, "API Error: Service unavailable"]);
  const chat = renderChat();
  expect(chat).toContain('class="error">API Error: Service unavailable');
  expect(chat).toMatch(/class="chat-outcome error">.*Failed<\/strong>/);
  const turns = renderToStaticMarkup(<TurnView lane="chat" index={0} />);
  expect(turns).toContain('class="note error">API Error: Service unavailable');
  for (const html of [chat, turns]) expect(html.match(/data-not-ours/g)).toHaveLength(1);
});

it.each([sleepWarning, modelWarning])("keeps an unexplained failure reportable after a historical warning: %s", (warning) => {
  failAfterPartial([warning], true);
  const chat = renderChat();
  expect(chat).not.toContain(renderToStaticMarkup(<>{warning}</>));
  expect(chat).toMatch(/class="chat-outcome error">.*Failed<\/strong>/);
});

it.each([sleepWarning, modelWarning])("keeps a failed project check reportable alongside %s", (warning) => {
  failAfterPartial([warning]);
  fact("turn.gate", { status: "failed" });
  expect(renderChat()).toMatch(/class="chat-outcome error">.*Checks failed<\/strong>/);
});

it("a running draft starts on one line and keeps Stop and Send together after Options", () => {
  const html = renderToStaticMarkup(<Composer lane="chat" />);
  expect(html).toMatch(/<textarea[^>]+rows="1"/);
  expect(html).toMatch(/Options.*class="composer-actions".*>Stop<.*>Send</);
  expect(html).toContain("Enter adds to the running turn");
});

it("a disconnected draft remains visible and cannot be sent", () => {
  Object.assign(fixture.lanes.chat, { draft: "Keep this", disconnected: true });
  const html = renderToStaticMarkup(<Composer lane="chat" />);
  expect(html).toContain("Reconnecting");
  expect(html).not.toContain("Enter adds");
  expect(html).toContain("Keep this");
  expect(html).toMatch(/composer-send" disabled/);
});

it("names nested and running MCP tools once and retains distinct subjects", () => {
  const lane = fixture.lanes.chat;
  lane.conv = applyFrames(lane.conv, [
    { op: "call", turn: "t", id: "mem", tool: "mcp__keel__task_memory", subject: "task_memory" },
    { op: "call", turn: "t", id: "kid", tool: "mcp__team_docs__findFiles", parent: "mem", subject: "README.md" },
    { op: "call", turn: "t", id: "issue", tool: "mcp__github__create_issue", subject: "Fix login" },
  ]);
  expect(renderChat()).toMatch(/3 tool calls.*3 running.*GitHub · Create issue Fix login/);
  fixture.inspect = true;
  const chat = renderChat();
  expect(chat).toMatch(/>Keel Memory<.*1 step · Team Docs · Find files README.md/);
  expect(chat).not.toContain(">task_memory<");
  expect(renderToStaticMarkup(<Composer lane="chat" />)).toContain("GitHub · Create issue Fix login");
});

it("uses check time instead of agent duration and displays the whole check command", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    endTurn();
    fact("turn.ended", { ms: 12000 });
    fact("turn.gate", { status: "running", command: "npm run typecheck && npm test", evidence: { started_at: Date.now() - 84000 } });
    const html = renderChat();
    expect(html).toMatch(/role="status".*Checking your changes<\/strong><\/span><span class="num">1m 24s/);
    expect(html).toContain("npm run typecheck &amp;&amp; npm test");
    expect(html).not.toContain("in 12s");
    fact("turn.gate", { status: "running" });
    expect(renderChat()).not.toMatch(/class="num"|chat-check-command|in 12s/);
  } finally { vi.useRealTimers(); }
});

it.each([
  ["aborted", "make check", "Checks stopped"],
  ["aborted", "make check (stopped: ran past the 600-second ceiling)", "Checks timed out"],
  ["unavailable", "make check", "Check result unavailable"],
  ["passed", "make check", "Checks passed"],
])("reports %s with %s as a single check result", (status, command, result) => {
  endTurn();
  fact("turn.gate", { status, command });
  const html = renderChat();
  expect(html).toContain(result);
  expect(html).not.toMatch(/Checking your changes|>Done</);
});

it("offers Queue during checks before a message is queued and explains automatic delivery", () => {
  fact("turn.gate", { status: "running", command: "npm test" });
  const html = renderToStaticMarkup(<Composer lane="chat" />);
  expect(html).toMatch(/Queued messages send automatically.*>Stop<.*>Queue</);
  expect(html).not.toMatch(/Enter adds|npm test/);
});

it.each([{ disconnected: true }, { pending: [{}] }, { receipt: { prompt: "First" } }, { queued: [{ failed: true, attachments: [], id: "q", text: "First" }] }])(
  "suppresses automatic-send promises when blocked by %o", (blocked) => {
    fact("turn.gate", { status: "running" });
    Object.assign(fixture.lanes.chat, blocked);
    expect(renderToStaticMarkup(<Composer lane="chat" />)).not.toContain("send automatically");
  },
);

it("shows recorded changes and line signs immediately between collapsed command runs", () => {
  const lane = fixture.lanes.chat;
  const cmd = (id: string) => ({ op: "call", turn: "t", id, tool: "Bash", subject: id });
  lane.conv = applyFrames(lane.conv, [cmd("two"), { ...cmd("patch"), tool: "Edit", input: { changes: [
    { path: "one.txt", kind: { type: "add" }, diff: "aaa\nbbb\nccc\nhidden" },
    { path: "two.txt", kind: { type: "update" }, diff: "@@ -8 +8 @@\n-gone\n+replacement" },
  ] } }, { op: "result", turn: "t", id: "patch", state: "ok", output: "raw-output" }, cmd("four"), cmd("five")]);
  const html = renderChat();
  expect(html.match(/2 tool calls/g)).toHaveLength(2);
  expect(html).toMatch(/2 tool calls.*Edited.*2 files.*\+5.*−1.*Show details.*one.txt.*aaa.*ccc.*two.txt.*gone.*replacement.*2 tool calls/);
  expect(html).toContain('class="edit-sign">−');
  expect(html).not.toMatch(/>hidden<|raw-output/);
});

it("keeps legacy paths and stopped attempts distinct from successful changes", () => {
  const lane = fixture.lanes.chat;
  lane.conv = applyFrames(lane.conv, [
    { op: "wrote", turn: "t", paths: ["legacy.rs"] },
    { op: "call", turn: "t", tool: "Edit", id: "edit", input: { TargetFile: "a", TargetContent: "earlier", ReplacementContent: "later" } },
    { op: "close", turn: "t", reason: "interrupted" },
  ]);
  expect(renderChat()).toMatch(/Recorded.*legacy.rs.*Diff unavailable.*Edit stopped.*Proposed changes.*earlier.*later/);
});

it.each([
  ["/fixture", undefined, "/fixture/src/a.rs"],
  ["/fixture", "test", "/fixture/.keel/worktrees/test/src/a.rs"],
  ["C:\\repo", undefined, "c:\\repo\\src\\a.rs"],
] as const)("counts a %s checkout path and its relative file fact once", (project, wt, path) => {
  const lane = fixture.lanes.chat;
  lane.project = project;
  lane.wt = wt;
  fact("turn.started", { snapshot: "tree" });
  lane.conv = applyFrames(lane.conv, [
    { op: "call", turn: "t", tool: "Edit", id: "edit", writes: [path] },
    { op: "result", turn: "t", id: "edit", state: "ok" },
  ]);
  endTurn();
  fact("turn.files", { files: ["src/a.rs"] });
  expect(renderChat()).toMatch(/1 file changed.*See changes.*Undo/);
});

it("keeps an outside path and a POSIX filename containing a backslash distinct", () => {
  endTurn();
  fact("turn.files", { files: ["src/a.rs", "/fixture-two/src/a.rs", "src\\a.rs"] });
  expect(renderChat()).toContain("3 files changed");
});
