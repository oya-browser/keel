// A phone must never open the right-looking title on the wrong checkout or computer.
import { expect, test, vi } from "vitest";
import type { Api } from "../src/api";
import type { LaneInfo } from "../src/controller";
import { laneLink, sessionActions } from "../src/sessions";

const desk = (agent: string, props: Partial<LaneInfo> = {}) => ({
  id: "lane", known: false, interface: "chat", agent, ...props,
} as LaneInfo);

test.each(["claude", "codex"])("new %s chat waits for a matching publication and retries with the same ID", async (provider) => {
  const post = vi.fn().mockResolvedValue({ lane: "lane" });
  const lane = desk(provider);
  const get = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([lane]);
  const publish = vi.fn();
  const actions = sessionActions({ post, get } as unknown as Api, "p", () => true, publish);
  const request = { id: "lane", provider };
  await expect(actions.open(request)).rejects.toThrow("confirm");
  expect(publish).not.toHaveBeenCalled();
  expect(await actions.open(request)).toBe(lane);
  expect(post.mock.calls).toEqual(Array(2).fill(["/p/p/api/lanes/open", request]));
  expect(publish).toHaveBeenCalledExactlyOnceWith([lane]);
});

test.each(["claude", "codex"])("%s History preserves external read-only status and checkout", async (provider) => {
  const lane = desk(provider, { known: true, wt: "my-branch", session: "abc", elsewhere: true });
  const post = vi.fn().mockResolvedValue({ lane: "lane" });
  const get = vi.fn().mockResolvedValueOnce([{ ...lane, wt: undefined }]).mockResolvedValue([lane]);
  const actions = sessionActions({ post, get } as unknown as Api, "p", () => true, vi.fn());
  const request = { id: "other", provider, wt: "my-branch", session: "abc" };
  await expect(actions.open(request)).rejects.toThrow("confirm");
  expect(await actions.open(request)).toBe(lane);
  expect(laneLink("p", lane, false)).toBe("#lane/p/lane");
});

test("a terminal row goes to the live grid unless it needs an answer", () => {
  const lane = desk("agent", { interface: "terminal" });
  expect(laneLink("p", lane, false)).toBe("#terminal/p/lane");
  expect(laneLink("p", lane, true)).toBe("#lane/p/lane");
});

test("cancelled pairing cannot navigate even if the last read returns a valid lane", async () => {
  let active = true;
  const post = vi.fn().mockResolvedValue({ lane: "lane" });
  const get = vi.fn().mockImplementation(() => { active = false; return [desk("agent")]; });
  const publish = vi.fn();
  const actions = sessionActions({ post, get } as unknown as Api, "p", () => active, publish);
  await expect(actions.open({ id: "lane", provider: "agent" })).rejects.toThrow();
  await expect(actions.history()).rejects.toThrow("Reconnect");
  expect(publish).not.toHaveBeenCalled();
});
