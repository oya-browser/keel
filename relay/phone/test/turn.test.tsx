// Exercise the phone's actual turn components and disclosure handlers without a native shell.
import type { ComponentChildren, VNode } from "preact";
import { beforeEach, expect, test, vi } from "vitest";
import { applyFrames, type Turn } from "../../../desktop/src/reduce";
import { TurnView } from "../src/turn";

// Each disclosure has one boolean hook. Keep it by component key during streamed rerenders.
const state = vi.hoisted(() => ({ key: "", values: new Map<string, boolean>() }));
vi.mock("preact/hooks", () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: () => {},
  useMemo: (read: () => unknown) => read(),
  useState: (initial: boolean) => {
    const key = state.key;
    return [state.values.get(key) ?? initial, (next: boolean) => state.values.set(key, next)];
  },
}));
beforeEach(() => state.values.clear());

type Props = { children?: ComponentChildren; class?: string; "aria-expanded"?: boolean; onClick?(): void };

function draw(turn: Turn, draft?: (text: string) => void, changes?: () => void) {
  const actions = new Map<string, () => void>();
  const buttons: Props[] = [];
  function visit(node: ComponentChildren): string {
    if (Array.isArray(node)) return node.map(visit).join("");
    if (node == null || typeof node === "boolean") return "";
    if (typeof node !== "object" || !("props" in node)) return String(node);
    const { type, props, key } = node as VNode<Props>;
    if (typeof type === "function") {
      state.key = `${type.name}:${key ?? ""}`;
      return visit((type as (p: Props) => ComponentChildren)(props));
    }
    if (type === "button" && props["aria-expanded"] !== undefined) buttons.push(props);
    const text = visit(props.children);
    if (type === "button" && props.onClick) actions.set(text.trim(), props.onClick);
    return text;
  }
  const text = visit(<TurnView turn={turn} agent="Agent" draft={draft} changes={changes} />);
  return { text, buttons, actions };
}

const start = { op: "open", turn: "t", prompt: "Inspect" };

test("a failed turn does not end with a successful Done footer", () => {
  const [turn] = applyFrames({ turns: [] }, [start, { op: "close", turn: "t", reason: "failed" }]).turns;
  expect(draw(turn).text).toContain("Failed");
  expect(draw(turn).text).not.toContain("Done");
});
const call = (id: string, tool = "Bash", parent?: string) => ({ op: "call", turn: "t", id, tool, parent, subject: id });
const ok = (id: string) => ({ op: "result", turn: "t", id, state: "ok" });

test.each(["codex", "claude", "antigravity"])("%s calls stay compact live and on replay, with failures available on tap", (provider) => {
  const frames = [start, ...Array.from({ length: 19 }, (_, i) => [
    { ...call(`${provider}-${i}`), input: { command: `command-${i}` } },
    ...(i === 18 ? [] : [{ ...ok(`${provider}-${i}`), state: i < 3 ? "failed" : "ok", output: "Service unavailable", cut: 10 }]),
  ]).flat()];
  const live = applyFrames({ turns: [] }, frames);
  const first = draw(live.turns[0]);
  expect(first.buttons).toHaveLength(1);
  expect(first.text).toContain("19 tool calls · 1 running · 3 failed");
  expect(first.text).toContain("command-18");
  expect(first.text).not.toContain("command-0");
  first.buttons[0].onClick!();
  const replay = applyFrames(live, [...frames, { op: "close", turn: "t", reason: "interrupted" }]);
  const opened = draw(replay.turns[0]);
  expect(opened.buttons).toHaveLength(20);
  expect(opened.text).toMatch(/3 failed · 1 stopped.*command-0.*Service unavailable.*10 characters omitted.*command-2/);
  opened.buttons[0].onClick!();
  expect(draw(replay.turns[0]).buttons).toHaveLength(1);
});

test("a tapped single call stays open as a group forms and deeper child work remains inspectable", () => {
  const single = applyFrames({ turns: [] }, [start, call("first", "Agent")]);
  draw(single.turns[0]).buttons[0].onClick!();
  const [turn] = applyFrames(single, [
    call("memory", "mcp__keel__task_memory", "first"), call("nested", "Read", "memory"),
    { ...call("next"), reason: "Check output" },
  ]).turns;
  const promoted = draw(turn);
  expect(promoted.buttons[0]["aria-expanded"]).toBe(true);
  expect(promoted.text).toContain("Keel Memory");
  expect(promoted.text).not.toContain("mcp__keel__task_memory");
  promoted.buttons[2].onClick!();
  expect(draw(turn).text).toMatch(/mcp__keel__task_memory.*nested/);
  draw(turn).buttons.at(-1)!.onClick!();
  expect(draw(turn).text).toContain("Check output");
});

test("tap reveals the rest of an edit, raw data and output between two command groups", () => {
  const change = { path: "a.txt", kind: { type: "add" }, diff: "one\ntwo\nthree\nfour" };
  const [turn] = applyFrames({ turns: [] }, [start, call("1"), call("2"),
    { ...call("edit", "Edit"), input: { changes: [change] } }, { ...ok("edit"), output: "details", cut: 11 },
    call("3"), call("4"), { op: "wrote", turn: "t", paths: ["old"] },
  ]).turns;
  const view = draw(turn);
  expect(view.text).toMatch(/2 tool calls.*Added.*a.txt.*\+4.*−0.*Show details.*1\+one.*3\+three.*2 tool calls.*Recorded.*old.*Diff unavailable/);
  expect(view.text).not.toContain("four");
  view.buttons[1].onClick!();
  const opened = draw(turn);
  expect(opened.text).toMatch(/Hide details.*4\+four.*changes.*details.*11 characters omitted/s);
  opened.buttons[1].onClick!();
  expect(draw(turn).text).not.toContain("four");
});

test("nested Claude and Antigravity patches stay inside their parent with their own outcome", () => {
  const [turn] = applyFrames({ turns: [] }, [start, call("parent", "Agent"),
    { ...call("a", "Write", "parent"), input: { file_path: "new.ts", content: "written" } }, ok("a"),
    { ...call("b", "Edit", "parent"), input: { TargetFile: "b.ts", TargetContent: "old", ReplacementContent: "new", StartLine: 14 } },
    { ...ok("b"), state: "failed" },
  ]).turns;
  const view = draw(turn);
  expect(view.text).not.toContain("written");
  view.buttons[0].onClick!();
  expect(draw(turn).text).toMatch(/Wrote.*written.*Edit failed.*Proposed changes.*14−old.*14\+new/);
});

test("the agent speaks once under its name, with notices visible and reasoning initially closed", () => {
  const text = (kind: string, append: string) => ({ op: "text", turn: "t", step: append, kind, append });
  const [turn] = applyFrames({ turns: [] }, [start, text("think", "private"), text("say", "answer"),
    text("notice", "notice"), text("you", "follow up"), text("say", "again")]).turns;
  const view = draw(turn);
  expect(view.text).toMatch(/You.*Inspect.*Reasoning.*Agent.*answer.*notice.*You · while it worked.*follow up.*again/);
  expect(view.text.match(/Agent/g)).toHaveLength(1);
  expect(view.text).not.toContain("private");
  view.actions.get("Reasoning")!();
  expect(draw(turn).text).toContain("private");
});

test("reuse and repair prepare only editable text, and read-only views expose neither action", () => {
  const [turn] = applyFrames({ turns: [] }, [
    { ...start, prompt: "Help\nAttached files in this checkout (read them):\n.keel/attachments/1-photo.jpg" },
    { op: "close", turn: "t", reason: "done" },
  ]).turns;
  turn.gate = { status: "failed", problems: [{ file: "a.ts", line: 9, message: "missing" }] };
  turn.files = ["a.ts", "a.ts"];
  turn.ms = 98000;
  const draft = vi.fn();
  const changes = vi.fn();
  const view = draw(turn, draft, changes);
  expect(view.text).toMatch(/Checks failed.*1m 38s.*1 file changed/);
  expect(view.text).not.toContain("missing");
  view.actions.get("Reuse")!();
  expect(draft).toHaveBeenCalledWith("Help");
  view.actions.get("Problems (1)")!();
  expect(draw(turn).text).toContain("a.ts:9 missing");
  view.actions.get("Fix it")!();
  expect(draft).toHaveBeenLastCalledWith(expect.stringContaining("a.ts:9 missing"));
  view.actions.get("See changes")!();
  expect(changes).toHaveBeenCalledOnce();
  expect(draw(turn).text).not.toMatch(/Fix it|Reuse/);
});
