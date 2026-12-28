// One group per lane, and a count that is the list it stands for.
import { expect, it } from "vitest";
import { attentionItems, type AttentionSource } from "../attention";
import { orderAttention } from "../delivery";
import { ATTENTION_PRIORITY } from "../delivery/constants";
import { applyFrames, type Turn } from "../reduce";
import type { Lane } from "../store";
import { childScope } from "../subagents";
import { jobGroups, needsCount } from "./rows";

const turn = (over: Partial<Turn> = {}): Turn => ({ ...applyFrames({ turns: [] }, [{ op: "open", turn: "t", prompt: "Go" }]).turns[0], ...over });
const lane = (id: string, over: Partial<Lane> = {}, t: Partial<Turn> = {}): Lane => ({ id, project: "/p", title: id, agent: "claude", known: true, isolated: false, jobs: [], queued: [], conv: { turns: [turn(t)] }, running: false, loaded: true, pending: [], ...over });
function groups(lanes: Lane[], saved: { id: string; title: string; lanes: string[]; reasons: string[]; recurring: boolean; priority: number; project: string }[] = []) {
  const source: AttentionSource = { order: ["/p"], projects: { "/p": { name: "P", lanes: lanes.map((l) => l.id) } }, lanes: Object.fromEntries(lanes.map((l) => [l.id, l])) };
  const rows = orderAttention(attentionItems(source), saved, source.order), g = jobGroups(source, rows);
  return { rows, reconnecting: g.reconnecting, needs: g.needs.map((r) => "lane" in r.item && r.item.lane), updates: g.updates.map((r) => "lane" in r.item ? r.item.lane : r.item.id), unknown: g.unknown.map((r) => r.lane), working: g.working.map((r) => r.lane), done: g.done.map((r) => r.lane) };
}
const ended = { closed: "done", ended: true };
const asks: Partial<Lane> = { running: true, pending: [{ id: "p", lane: "l", session_id: "s", tool: "Bash", command: "", input: {}, rules: [] }] };

it("puts each lane in the first group that fits and counts only what waits", () => {
  const g = groups([lane("ask", asks), lane("busy", { running: true }), lane("read", {}, ended), lane("unread", { unseen: true }, ended), lane("odd", { unseen: true }, { closed: "something-new" }), lane("red", {}, { ...ended, gate: { status: "failed" } })]);
  expect(g).toMatchObject({ needs: ["ask", "red"], updates: ["odd"], working: ["busy"], done: ["unread", "read"], reconnecting: 0 });
  expect(needsCount(g.rows)).toBe(g.needs.length);
});
it("a dev server left running is not work, and a helper still running is", () => {
  const base = lane("helper", { session: "s" }, ended);
  const helping = { ...base, subagents: { scope: childScope(base), connected: true, truncated: false, invocations: [{ id: "c", status: "working" as const, output: "available" as const }] } };
  expect(groups([lane("server", { shells: 1 }, ended), helping])).toMatchObject({ working: ["helper"], done: ["server"] });
});
it("a lane it cannot reach is counted as reconnecting, never as working or done", () => {
  expect(groups([lane("lost", { running: true, disconnected: true }), lane("lost-done", { disconnected: true }, ended)])).toMatchObject({ working: [], done: [], reconnecting: 2 });
});
it("a saved task's conversations are still listed for their own jobs", () => {
  const task = { id: "task", title: "Task", lanes: ["busy", "read"], reasons: ["1 unresolved correction"], recurring: false, priority: ATTENTION_PRIORITY.correction, project: "/p" };
  expect(groups([lane("busy", { running: true }), lane("read", {}, ended)], [task])).toMatchObject({ needs: [], updates: ["task"], working: ["busy"], done: ["read"] });
});
it("a read turn that ended without saying how is listed as unknown, never as done or missing", () => {
  expect(groups([lane("gone", {}, { closed: "gone", ended: true }), lane("open"), lane("empty", { conv: { turns: [] } })])).toMatchObject({ working: [], done: [], updates: [], unknown: ["gone", "open"] });
});
