// Task-based attention survives closed lanes and keeps handoff aliases on a single persisted row.
import {expect,it} from "vitest";
import {savedAttention} from "./attention";
import type {SchedulePage, TaskSummary} from "./model";
const task:TaskSummary={task:"stable-task",title:"Fix checkout",source:"owner/repo#1",owner:{lane:"current",provider:"codex",session:"s",checkout:"/p"},lanes:["old","current"],unresolved:2,remote_open:1,managed:true};
const halted: SchedulePage = {
  schedules: [], occurrences: [], controller_error: "Execution state is busy. Retry the same operation.",
};
const occurrence = { id: "run", schedule: "s", phase: "stopped", due_at: 1 };

it("never offers Resume for an unknown status with an active run", () => {
  expect(savedAttention(undefined, { schedules: [], occurrences: [], active: "run", controller_pending: true })).toEqual([]);
});
it("omits dispatcher alerts across empty projects with saved halts", () => {
  const projects = [halted, halted, halted];
  expect(projects.flatMap(page => savedAttention(undefined, page))).toEqual([]);
});
it("ignores completed history without hiding unrelated task alerts", () => {
  const items = savedAttention({ tasks: [task] }, { ...halted, occurrences: [occurrence] });
  expect(items.map(item => item.id)).toEqual([task.task]);
});
it("retains dispatcher recovery for a paused definition", () => {
  const schedule = { id: "s", revision: 0, name: "Audit", prompt: "check", provider: "codex" as const, base: "main", interval: 60, duration: 60, enabled: false };
  expect(savedAttention(undefined, { ...halted, schedules: [schedule] })).toMatchObject([{ id: "dispatcher" }]);
});
it.each([{ active: "run" }, { active_occurrence: { ...occurrence, phase: "unconfirmed" } }])(
  "retains dispatcher recovery when only an active slot is present (%j)", active => {
    expect(savedAttention(undefined, { ...halted, ...active })).toMatchObject([{ id: "dispatcher" }]);
  },
);
it("keys corrections by task instead of duplicating provider handoff lanes",()=>{
  const items=savedAttention({tasks:[task]});expect(items).toHaveLength(1);expect(items[0]).toMatchObject({id:"stable-task",lanes:["old","current"],reasons:["2 unresolved corrections"]});
});
it("keeps failed historical checks and uncertain recurring slots visible",()=>{
  const items=savedAttention({tasks:[{...task,unresolved:0,check:{id:"check",status:"failed",source:"turn",command:null,plan:"plan",started_at:1,completed_at:2,before:null,after:null,successor:null,problems:[]}}]}, {schedules:[{id:"s",revision:0,name:"Maintenance",prompt:"check",provider:"codex",base:"main",interval:60,duration:60,enabled:false}],active:"run",occurrences:[{id:"run",schedule:"s",phase:"unconfirmed",due_at:1}]});
  expect(items.map((item)=>item.reasons.join())).toEqual(["Last recorded checks: failed","Active run: unconfirmed"]);
});
