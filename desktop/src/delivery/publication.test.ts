// Publication status follows its exact durable receipt after retrying from another surface.
import {expect,it,vi} from "vitest";
vi.mock("./state",()=>({refreshDelivery:vi.fn(),deliveryChanged:vi.fn()}));
const api=vi.hoisted(()=>({post:vi.fn(),get:vi.fn()}));
vi.mock("../api",()=>api);
import {publicationReceipt,publishTask} from "./publication";
import {requestId} from "./actions";
const stale={id:"captured",kind:"publication",phase:"unconfirmed",error:"Lost response"};
it("replaces an unconfirmed local label after its saved-operation retry completes",()=>{expect(publicationReceipt(stale,[{id:"captured",kind:"publication",phase:"completed"}])).toEqual({id:"captured",kind:"publication",phase:"completed"});});
it("cannot use another receipt or an older projection to regress a confirmed result",()=>{expect(publicationReceipt(stale,[{id:"other",kind:"publication",phase:"completed"}])).toBe(stale);const completed={...stale,phase:"completed"};expect(publicationReceipt(completed,[stale])).toBe(completed);});

const view={record:{task:"t1",revision:3,form:{title:"x",body:"",draft:false,base:"main",seeded:true,edited:false}},owner:{lane:"l",checkout:"/c",session:"s"},identity:{head:"a",tree:"b"}} as never;
const prepared={view,form:(view as {record:{form:never}}).record.form};
it("tells the strip who an Open waits on, then that it no longer waits",async()=>{
  vi.useFakeTimers();
  api.post.mockResolvedValue({});
  api.get.mockResolvedValueOnce({id:"r",kind:"publication",phase:"reserved",waiting:{kind:"lane",lane:"l"}}).mockResolvedValueOnce({id:"r",kind:"publication",phase:"completed"});
  const seen:unknown[]=[];
  const done=publishTask({port:1,token:"t"},"l",prepared,(w)=>seen.push(w?.waiting));
  await vi.runAllTimersAsync();
  expect(await done).toBe(true);
  expect(seen).toEqual([{kind:"lane",lane:"l"},undefined,undefined]);
  vi.useRealTimers();
});
it("a cancelled wait is not an error, and the next click is a new request",async()=>{
  api.post.mockResolvedValue({});
  api.get.mockResolvedValueOnce({id:"r",kind:"publication",phase:"stopped"});
  const input={owner:(view as {owner:unknown}).owner,identity:(view as {identity:unknown}).identity,revision:3,form:prepared.form};
  const before=requestId("publish:t1",input);
  expect(await publishTask({port:1,token:"t"},"l",prepared)).toBe(false);
  expect(requestId("publish:t1",input)).not.toBe(before);
});
it("a failed Open makes a new request on the next click instead of reading the failure back",async()=>{
  api.post.mockResolvedValue({});
  api.get.mockResolvedValueOnce({id:"r",kind:"publication",phase:"failed_before_acceptance",error:"The turn added commit abc"});
  const input={owner:(view as {owner:unknown}).owner,identity:(view as {identity:unknown}).identity,revision:3,form:prepared.form};
  const before=requestId("publish:t1",input);
  await expect(publishTask({port:1,token:"t"},"l",prepared)).rejects.toThrow("The turn added commit abc");
  expect(requestId("publish:t1",input)).not.toBe(before);
});
it("a poll that fails mid-wait still says it is no longer waiting",async()=>{
  api.post.mockResolvedValue({});
  api.get.mockResolvedValueOnce({id:"r",kind:"publication",phase:"reserved",waiting:{kind:"terminal"}}).mockRejectedValueOnce(new Error("daemon gone"));
  vi.useFakeTimers();
  const seen:unknown[]=[];
  const done=publishTask({port:1,token:"t"},"l",prepared,(w)=>seen.push(w?.waiting)).catch((e:Error)=>e.message);
  await vi.runAllTimersAsync();
  expect(await done).toBe("daemon gone");
  expect(seen.at(-1)).toBeUndefined();
  vi.useRealTimers();
});
