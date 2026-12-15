// Endpoint generations discard stale reads and partial failures preserve the last useful task list.
import { afterEach,expect,it,vi } from "vitest";
const api=vi.hoisted(()=>({get:vi.fn()}));vi.mock("../api",()=>({get:api.get}));
afterEach(()=>{vi.useRealTimers();vi.resetModules();api.get.mockReset();});
const ep={port:12,token:"window"};
const pending = { schedules: [], occurrences: [], controller_pending: true };
const healthy = { ...pending, controller_pending: false };

it.each([null, "Storage failure"])("rechecks only schedules and preserves task errors on recovery (%s)", async controller_error => {
  vi.useFakeTimers();
  const state = await import("./state");
  api.get.mockRejectedValueOnce(new Error("tasks unavailable")).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...healthy, controller_error });
  await state.refreshDelivery(ep);
  expect(state.projectDelivery(ep)?.schedules).toEqual(pending);
  await vi.runAllTimersAsync();
  expect(api.get.mock.calls.map(([, path]) => path)).toEqual(["/api/tasks", "/api/delivery/schedules", "/api/delivery/schedules"]);
  expect(state.projectDelivery(ep)?.schedules).toEqual({ ...healthy, controller_error });
  expect(state.projectDelivery(ep)?.error).toContain("tasks unavailable");
});

it.each(["busy", "offline"])("stops after one delayed read if still %s", async reason => {
  vi.useFakeTimers();
  const state = await import("./state");
  api.get.mockResolvedValueOnce({tasks: []}).mockResolvedValueOnce(pending);
  if (reason === "busy") api.get.mockResolvedValueOnce(pending);
  else api.get.mockRejectedValueOnce(new Error("offline"));
  await state.refreshDelivery(ep);
  await vi.runAllTimersAsync();
  expect(api.get).toHaveBeenCalledTimes(3);
  expect(state.projectDelivery(ep)?.schedules).toEqual(pending);
});

it.each([true, false])("a newer refresh supersedes a scheduled retry (already sent %s)", async sent => {
  vi.useFakeTimers();
  const state = await import("./state");
  let finish!: (value: unknown) => void;
  api.get.mockResolvedValueOnce({tasks: []}).mockResolvedValueOnce(pending);
  await state.refreshDelivery(ep);
  if (sent) {
    api.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.runAllTimersAsync();
  }
  api.get.mockResolvedValueOnce({tasks: []}).mockResolvedValueOnce(healthy);
  await state.refreshDelivery(ep);
  if (sent) finish({ ...healthy, controller_error: "old halt" });
  await vi.runAllTimersAsync();
  expect(api.get).toHaveBeenCalledTimes(sent ? 5 : 4);
  expect(state.projectDelivery(ep)?.schedules).toEqual(healthy);
});
it("a failed refresh revokes current evidence while preserving cached history",async()=>{
  const state=await import("./state");const {initialTask}=await import("../../scripts/delivery/data");const view=initialTask();
  expect(state.observedTask({view,error:"offline"})).toMatchObject({checks_current:false,checks_passed:false,control_error:"offline",record:{task:"fixture-task"}});
  expect(view.checks_passed).toBe(true);
});
it("a late project read cannot replace a newer discovery snapshot",async()=>{
  let finish!:(value:unknown)=>void;
  api.get.mockImplementation((_ep,path)=>path==="/api/tasks"?new Promise((resolve)=>{finish=resolve;}):Promise.resolve({schedules:[],occurrences:[]}));
  const state=await import("./state"), old=state.refreshDelivery(ep);
  api.get.mockImplementation((_ep,path)=>Promise.resolve(path==="/api/tasks"?{tasks:[{task:"new"}]}:{schedules:[],occurrences:[]}));
  await state.refreshDelivery(ep);finish({tasks:[{task:"old"}]});await old;
  expect(state.projectDelivery(ep)?.tasks?.tasks[0].task).toBe("new");
});
it("execution read failure keeps previously observed task discovery with a visible error",async()=>{
  const state=await import("./state");api.get.mockImplementation((_ep,path)=>Promise.resolve(path==="/api/tasks"?{tasks:[{task:"saved"}]}:{schedules:[],occurrences:[]}));await state.refreshDelivery(ep);
  api.get.mockRejectedValue(new Error("storage unavailable"));await state.refreshDelivery(ep);
  expect(state.projectDelivery(ep)?.tasks?.tasks[0].task).toBe("saved");expect(state.projectDelivery(ep)?.error).toContain("storage unavailable");
});
