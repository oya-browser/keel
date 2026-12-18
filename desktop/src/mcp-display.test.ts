// Only presentation is translated. Distinct subjects and all exact approval identifiers survive.
import { expect, it } from "vitest";
import { approvalTool, mcpDisplay, mcpRule, shownTool } from "./mcp-display";

it.each([
  ["keel__task_memory", "Keel Memory"],
  ["keel__browser_click", "Browser · click"],
  ["keel__browser_hit_test", "Browser · hit test"],
  ["github__create_issue", "GitHub · Create issue"],
  ["my_server__findFiles", "My Server · Find files"],
  ["qa-helper__getAPIStatus", "QA Helper · Get API status"],
  ["docs__fetch_pdf", "Docs · Fetch PDF"],
])("gives %s a readable label", (parts, label) => {
  expect(shownTool("mcp__" + parts)).toBe(label);
});

it.each(["mcp__keel__task_memory", "task_memory", "Task Memory", "Keel Memory"])("removes repeated subject %s", (subject) => {
  expect(mcpDisplay("mcp__keel__task_memory", subject)).toEqual({ label: "Keel Memory", target: "" });
});

it("keeps the target's spelling when it is distinct", () => {
  expect(mcpDisplay("mcp__github__create_issue", "Fix API v3")).toEqual({ label: "GitHub · Create issue", target: "Fix API v3" });
});

it.each(["Bash", "mcp__empty__", "mcp____name", "mcp__a__b__c", "mcp__server", "mcp__?__?", "mcp__a___b"])("leaves %s unaltered", (id) => {
  expect(mcpDisplay(id)).toBeUndefined();
  expect(shownTool(id)).toBe(id);
});

it("keeps the full id in palette consent and distinguishes a server rule from a single action", () => {
  expect(approvalTool("mcp__keel__task_memory")).toBe("Keel Memory (mcp__keel__task_memory)");
  expect(mcpRule("mcp__keel")).toBe("all Keel tools");
  expect(mcpRule("mcp__keel__browser_click")).toBe("Browser · click");
  expect(mcpRule("mcp__a__b__c")).toBe("mcp__a__b__c");
});
