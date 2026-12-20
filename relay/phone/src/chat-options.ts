// Validate the small subset of runtime capabilities and draft settings used by phone Chat.
import { effortChoices, EFFORT_LABEL, modelProblem, type Effort } from "../../../desktop/src/chat-constants";
import type { LaneInfo } from "./controller";
import type { ServerEvent } from "./sse";
import type { Drafts } from "./work";

const COMMAND = /^[\w][\w.:-]{0,127}$/;
const MAX_CHOICES = 256;

/** Only these fields may change per message. The controller owns provider, session and checkout. */
export interface ChatOptions { model?: string; effort?: Effort }

/** Reject unexpected saved fields and never apply another provider's unsupported effort. */
export function validOptions(value: unknown, agent?: string, defaultModel?: string): value is ChatOptions {
  if (!value || typeof value !== "object" || !Object.keys(value).every((k) => k === "model" || k === "effort")) return false;
  const { model, effort } = value as ChatOptions;
  return (model !== undefined || effort !== undefined) &&
    (model === undefined || (typeof model === "string" && !modelProblem(model, agent))) &&
    (effort === undefined || effortChoices(agent, model || defaultModel || "").includes(effort));
}

/** Both the queue and the composer show exactly which fields differ from lane defaults. */
export function optionLabel({ model, effort }: ChatOptions) {
  return [model, effort && EFFORT_LABEL[effort]].filter(Boolean).join(" · ");
}

/** Preserve the plain-text draft format while isolating options by computer, lane and checkout. */
export function draftOptions(drafts: Drafts, scope: string, lane: Pick<LaneInfo, "agent" | "wt" | "model">) {
  const key = JSON.stringify([scope, lane.agent, lane.wt, "options"]);
  return {
    read(): ChatOptions | undefined {
      const raw = drafts.read(key);
      if (!raw) return;
      try {
        const value = JSON.parse(raw);
        if (validOptions(value, lane.agent, lane.model)) return value;
      } catch { /* A broken setting cannot prevent typing or replace the text draft. */ }
    },
    write: (value?: ChatOptions) => drafts.write(key, value ? JSON.stringify(value) : ""),
  };
}

/** Discard file choices after missed events or a change to this checkout. */
export function treeChanged(event: ServerEvent, wt?: string) {
  if (event.event === "connected" || event.event === "lagged") return true;
  if (event.event !== "tree.changed") return false;
  try { return (JSON.parse(event.data)?.wt ?? undefined) === wt; }
  catch { return true; }
}

/** Advertised options are suggestions. Ignore incomplete entries from old runtimes. */
export function capabilities(data: { models?: unknown; commands?: unknown } | null) {
  const models = new Map<string, string>();
  const commands = new Set<string>();
  if (Array.isArray(data?.models)) for (const item of data.models) {
    const id = item?.value ?? item?.id;
    const name = item?.displayName ?? item?.display_name ?? item?.name;
    if (typeof id === "string" && !modelProblem(id)) models.set(id, typeof name === "string" ? name : id);
    if (models.size === MAX_CHOICES) break;
  }
  if (Array.isArray(data?.commands)) for (const item of data.commands) {
    const name = typeof item === "string" ? item : item?.name;
    if (typeof name === "string" && COMMAND.test(name)) commands.add("/" + name);
    if (commands.size === MAX_CHOICES) break;
  }
  return { models: [...models], commands: [...commands] };
}
