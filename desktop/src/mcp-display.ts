// MCP identities stay exact in requests and rules. Only the words a person reads are formatted.
const names = new Map([
  ["github", "GitHub"], ["gitlab", "GitLab"], ["openai", "OpenAI"], ["chatgpt", "ChatGPT"],
  ["gmail", "Gmail"], ["youtube", "YouTube"], ["postgresql", "PostgreSQL"], ["mysql", "MySQL"],
  ...["API", "AWS", "CSS", "HTML", "HTTP", "HTTPS", "ID", "JSON", "MCP", "PR", "SQL", "UI", "URL", "QA", "PDF"].map(
    (name): [string, string] => [name.toLowerCase(), name],
  ),
]);

function readable(part: string, title = false): string {
  const known = names.get(part.toLowerCase());
  if (known) return known;
  const words = part.replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[_. -]+/);
  return words.map((word, index) => {
    const lower = word.toLowerCase();
    return names.get(lower) ?? (title || !index ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower);
  }).join(" ");
}

/** Only translate unambiguous server/action pairs. Preserve a real subject such as a file or URL. */
export function mcpDisplay(tool: string, subject = "") {
  if (!tool.startsWith("mcp__")) return;
  const parts = tool.split("__");
  if (parts.length !== 3 || !parts.slice(1).every((part) => /^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u.test(part))) return;
  const [, server, action] = parts;
  const browser = server === "keel" && action.startsWith("browser_") && action.length > "browser_".length;
  const operation = browser ? readable(action.slice("browser_".length)).toLowerCase() : readable(action);
  const label = tool === "mcp__keel__task_memory" ? "Keel Memory"
    : browser ? `Browser · ${operation}` : `${readable(server, true)} · ${operation}`;
  const target = subject.trim().toLowerCase();
  const duplicate = [tool, action, operation, label].some((s) => target === s.toLowerCase());
  return { label, target: duplicate ? "" : subject };
}

/** Use a single operation label in compact views that have no separate target. */
export function shownTool(tool: string): string {
  return mcpDisplay(tool)?.label ?? tool;
}

/** Server-wide permission and a single permitted operation have different consequences. */
export function mcpRule(rule: string): string | undefined {
  if (!rule.startsWith("mcp__")) return;
  const server = /^mcp__([\p{L}\p{N}][\p{L}\p{N}_.-]*)$/u.exec(rule)?.[1];
  if (server && !server.includes("__")) return `all ${readable(server, true)} tools`;
  return mcpDisplay(rule)?.label ?? rule;
}

/** Palette actions authorize a specific operation, so show its ID alongside the readable name. */
export function approvalTool(tool: string): string {
  const mcp = mcpDisplay(tool);
  return mcp ? `${mcp.label} (${tool})` : tool;
}
