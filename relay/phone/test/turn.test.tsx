// Exercise the phone's actual turn components and disclosure handlers without a native shell.
import type { ComponentChildren, VNode } from "preact";
import { beforeEach, expect, test, vi } from "vitest";
import { applyFrames, type Turn } from "../../../desktop/src/reduce";
import { TurnView } from "../src/turn";

// Each disclosure has one boolean hook. Keep it by component key during streamed rerenders.
const state = vi.hoisted(() => ({ key: "", values: new Map<string, boolean>() }));
vi.mock("preact/hooks", () => ({
  useMemo: (read: () => unknown) => read(),
  useState: (initial: boolean) => {
    const key = state.key;
    return [state.values.get(key) ?? initial, (next: boolean) => state.values.set(key, next)];
  },
}));
beforeEach(() => state.values.clear());

type Props = { children?: ComponentChildren; class?: string; "aria-expanded"?: boolean; onClick?(): void };

function draw(turn: Turn) {
  const buttons: Props[] = [];
  function visit(node: ComponentChildren): string {
    if (Array.isArray(node)) return node.map(visit).join("");
    if (!node || typeof node === "boolean") return "";
    if (typeof node !== "object" || !("props" in node)) return String(node);
    const { type, props, key } = node as VNode<Props>;
    if (typeof type === "function") {
      state.key = `${type.name}:${key ?? ""}`;
      return visit((type as (p: Props) => ComponentChildren)(props));
    }
    if (type === "button" && props["aria-expanded"] !== undefined) buttons.push(props);
    return visit(props.children);
  }
  const text = visit(<TurnView turn={turn} />);
  return { text, buttons };
}

const start = { op: "open", turn: "t", prompt: "Inspect" };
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
