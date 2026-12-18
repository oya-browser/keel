// A call's input decides how it is drawn, and an unknown shape is never guessed at.
import { describe, expect, it } from "vitest";
import { describe as said, toolView } from "./tool-view";

describe("toolView", () => {
  it("draws an edit as its changed lines between shared context", () => {
    const v = toolView("Edit", { file_path: "a.ts", old_string: "one\ntwo\nthree", new_string: "one\nTWO\nthree" });
    expect(v.kind).toBe("diff");
    if (v.kind !== "diff") return;
    expect(v.rows.map((r) => `${r.kind}:${"text" in r ? r.text : ""}`)).toEqual(["ctx:one", "del:two", "add:TWO", "ctx:three"]);
    expect([v.adds, v.dels]).toEqual([1, 1]);
  });
  it("draws a written file as added lines", () => {
    const v = toolView("Write", { file_path: "b.ts", content: "x\ny\n" });
    expect(v.kind === "diff" && v.rows.map((r) => r.kind)).toEqual(["add", "add"]);
  });
  it("separates a multi-edit's replacements", () => {
    const v = toolView("MultiEdit", { file_path: "c.ts", edits: [{ old_string: "a", new_string: "b" }, { old_string: "c", new_string: "d" }] });
    expect(v.kind === "diff" && v.rows.map((r) => r.kind)).toEqual(["del", "add", "hunk", "del", "add"]);
  });
  it("reads a todo list as a checklist", () => {
    expect(toolView("TodoWrite", { todos: [{ content: "Write it", status: "completed" }] })).toEqual({ kind: "todos", todos: [{ text: "Write it", status: "completed" }] });
  });
  it("shows a command as the command", () => {
    expect(toolView("Bash", { command: "ls" })).toEqual({ kind: "command", command: "ls" });
  });
  it("falls back to the raw input for a shape it does not know", () => {
    expect(toolView("Edit", { TargetFile: "a.rs", ReplacementChunks: [] }).kind).toBe("raw");
    expect(toolView("Read", { file_path: "a" }).kind).toBe("raw");
    expect(toolView("Bash", undefined).kind).toBe("raw");
  });
});

describe("describe", () => {
  it("says what a tool did in plain words", () => {
    expect(said("Edit", "/repo/src/app.tsx", { file_path: "/repo/src/app.tsx" })).toEqual({ verb: "Edited", object: "app.tsx" });
    expect(said("Bash", "npm test", { command: "npm test" })).toEqual({ verb: "Ran", object: "npm test" });
    expect(said("TodoWrite", "3 todos", {})).toEqual({ verb: "Updated the plan", object: "" });
  });
  it("keeps an unknown tool's own name", () => {
    expect(said("CustomTool", "thing", {})).toEqual({ verb: "CustomTool", object: "thing" });
  });
  it("names unfamiliar servers and actions without dropping a target", () => {
    expect(said("mcp__x__y", "thing", {})).toEqual({ verb: "X · Y", object: "thing" });
  });
  it.each([
    ["/bin/zsh -lc 'git status && git diff'", "git status && git diff"],
    [`/usr/bin/bash -c "rg 'unit test' src"`, "rg 'unit test' src"],
    ["/bin/sh -c pwd", "pwd"],
  ])("shortens only the preview of %s and keeps the complete command for expansion", (command, script) => {
    const input = { command };
    expect(said("Bash", "shortened subject", input)).toEqual({ verb: "Ran", object: script });
    expect(toolView("Bash", input)).toEqual({ kind: "command", command });
  });
  it.each([
    "./tools/zsh -lc 'git status'",
    "/bin/zsh -lc 'ls' && echo 'done'",
    '/bin/bash -c "echo $HOME"',
    "/bin/sh -c echo arg",
    "/bin/sh -c 'unterminated",
  ])("leaves an ambiguous shell invocation intact: %s", (command) => {
    expect(said("Bash", "", { command }).object).toBe(command);
  });
  it("uses a saved subject when the original input is missing", () => {
    expect(said("Bash", "pnpm test", undefined).object).toBe("pnpm test");
  });
  it("names a repeated MCP operation once and preserves distinct targets", () => {
    expect(said("mcp__keel__task_memory", "task_memory", {})).toEqual({ verb: "Keel Memory", object: "" });
    expect(said("mcp__keel__browser_read", "browser_read", {}).object).toBe("");
    expect(said("mcp__keel__browser_read", "Review the chat", {}).object).toBe("Review the chat");
  });
});

describe("big writes", () => {
  it("draws only the rows that will be shown, and still counts every line", () => {
    const v = toolView("Write", { file_path: "lock.json", content: "x\n".repeat(30_000) });
    expect(v.kind === "diff" && v.rows.length).toBeLessThanOrEqual(401);
    expect(v.kind === "diff" && v.adds).toBe(30_000);
  });
});
