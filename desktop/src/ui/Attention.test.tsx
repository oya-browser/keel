// Rendering checks pin honest coverage, escaped metadata and one contextual primary action.
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { attentionItems, type AttentionSource } from "../attention";
import type { Lane } from "../store";
const fake = vi.hoisted(() => ({ state: {} as AttentionSource }));
vi.mock("../store", () => ({ useStore: (select: (state: AttentionSource) => unknown) => select(fake.state) }));
import { AttentionButton } from "./Attention";
import { AttentionDialog } from "./AttentionDialog";
import { AttentionRow } from "./AttentionRow";

const lane = (id: string, over: Partial<Lane> = {}): Lane => ({ id, project: "/project", title: id, agent: "claude", known: true, isolated: false, jobs: [], queued: [], conv: { turns: [] }, running: false, loaded: true, pending: [], ...over });
function state(lanes: Lane[]) {
  fake.state = { order: ["/project"], projects: { "/project": { name: "Project", lanes: lanes.map((lane) => lane.id) } }, lanes: Object.fromEntries(lanes.map((lane) => [lane.id, lane])) };
}
const render = () => renderToStaticMarkup(<AttentionDialog close={() => {}} activate={() => {}} openProject={async () => {}} />);

it("exposes all live reasons, disconnection and a unique action name without embedding HTML", () => {
  state([lane("q", { title: '<img src=x onerror="alert(1)">', error: '<script>unsafe</script>', pending: [{ id: "p", lane: "q", session_id: "s", tool: "AskUserQuestion", command: "", input: {}, rules: [] }], disconnected: true })]);
  const html = render();
  expect(html).toContain("Needs your answer"); expect(html).toContain("unsafe");
  expect(html).toContain("Disconnected — details may be out of date.");
  expect(html).toContain("&lt;script&gt;unsafe&lt;/script&gt;"); expect(html).not.toContain("<script>"); expect(html).not.toContain("<img ");
  expect(html).toContain("Answer question — Project");
  expect(html).toContain('aria-modal="true"');
});

it("counts lanes and gives only the first row a primary action", () => {
  state([lane("q", { unseen: true, error: "error", pending: [{ id: "p", lane: "q", session_id: "s", tool: "Bash", command: "", input: {}, rules: [] }] }), lane("other", { unseen: true })]);
  expect(render()).toMatch(/Review request/);
  expect((render().match(/class="primary"/g) ?? []).length).toBe(1);
  expect(renderToStaticMarkup(<AttentionButton open={() => {}} />)).toContain('aria-label="Attention · 2 lanes"');
  const [item] = attentionItems(fake.state);
  // A row's own action is never primary off the top; its request card keeps its Allow.
  expect(renderToStaticMarkup(<AttentionRow item={item} first={false} activate={() => {}} />)).not.toContain('class="primary" aria-label="Review request');
});

it("does not call an empty partial list all clear and offers a real first-use action", () => {
  state([lane("unloaded", { loaded: false })]);
  expect(render()).toContain("No loaded updates yet."); expect(render()).toContain("1 conversation hasn’t loaded yet — open it to see its updates.");
  expect(render()).not.toContain("All clear");
  state([]); expect(render()).toContain("You’re all caught up.");
  fake.state.order = [];
  expect(render()).toContain("Open a project to see questions"); expect(render()).toContain("Open project…");
  expect((render().match(/class="primary"/g) ?? []).length).toBe(1);
});

it("puts what waits on the person above an unread ending, answers requests in place, and offers Mark read", () => {
  const said = { turns: [{ id: "t", key: null, prompt: "go", steps: ["b:1"], blocks: { 1: { kind: "say", text: "Moved the  store\nto disk." } }, calls: {}, children: {}, failures: [], files: [], raw: 0, ended: true, closed: "done" }] } as unknown as Lane["conv"];
  state([lane("news", { unseen: true, conv: said }), lane("ask", { pending: [{ id: "p", lane: "ask", session_id: "s", tool: "Bash", command: "ls", input: {}, rules: [] }] })]);
  const html = render();
  expect(html.indexOf("Needs you")).toBeLessThan(html.indexOf('aria-label="Done"'));
  expect(html.indexOf("Needs you")).toBeLessThan(html.indexOf('data-attention-row="ask"'));
  expect(html.indexOf('aria-label="Done"')).toBeLessThan(html.indexOf('data-attention-row="news"'));
  expect(html).toContain("Moved the store to disk.");
  expect(html).toContain("Mark read");
  expect(html).toContain("approval-deny");
});

it("lists each lane in one group, counts only what waits, and shows how the lane on screen went", () => {
  const turn = (over: object) => ({ turns: [{ id: "t", key: null, prompt: "Add a limit", steps: [], blocks: {}, calls: {}, children: {}, failures: [], files: [], raw: 0, ended: false, ...over }] }) as unknown as Lane["conv"];
  state([lane("ask", { pending: [{ id: "p", lane: "ask", session_id: "s", tool: "Bash", command: "ls", input: {}, rules: [] }], conv: turn({}), running: true }), lane("busy", { running: true, conv: turn({ startedAt: new Date().toISOString() }) }), lane("read", { conv: turn({ closed: "done", ended: true, gate: { status: "passed" } }) }), lane("gone", { running: true, disconnected: true, conv: turn({}) })]);
  (fake.state as unknown as { active: string }).active = "read";
  const html = render();
  for (const id of ["ask", "busy", "read"]) expect(html.split(`data-attention-row="${id}"`)).toHaveLength(2);
  expect(html).not.toContain('data-attention-row="gone"'); expect(html).toContain("1 conversation reconnecting.");
  expect(html.indexOf("Needs you")).toBeLessThan(html.indexOf('aria-label="Working"')); expect(html.indexOf('aria-label="Working"')).toBeLessThan(html.indexOf('aria-label="Done"'));
  expect(html).toContain("Finished · Checks passed"); expect(html).toContain("How this job went"); expect(html).toContain("Add a limit");
  expect(renderToStaticMarkup(<AttentionButton open={() => {}} />)).toContain('aria-label="Attention · 1 lane"');
});
