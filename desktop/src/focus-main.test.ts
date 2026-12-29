// The café above a chat stays as it was left, and one over a terminal is a separate choice.
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ cafe: true, cafeOver: false, lanes: { chat: {}, term: { interface: "terminal" } } }));
const focus = vi.hoisted(() => ({ chat: vi.fn(), terminal: vi.fn() }));
vi.mock("./store", () => ({ useStore: { getState: () => state, setState: (next: object) => Object.assign(state, next) } }));
vi.mock("./typers", () => ({ terminalLease: () => ({ focus: focus.terminal }) }));
vi.mock("./chat-focus", () => ({ requestChatFocus: focus.chat }));
import { cafeOpen, focusTyping, toggleCafe } from "./focus-main";

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear(); vi.clearAllMocks(); Object.assign(state, { cafe: true, cafeOver: false });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
  vi.stubGlobal("localStorage", { setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
});
it("a chat shows the café without being asked, a terminal does not", () => {
  expect([cafeOpen(state, "chat"), cafeOpen(state, "term")]).toEqual([true, false]);
});
it("hiding it above a chat is remembered, and showing it again forgets that", () => {
  toggleCafe("chat"); expect([state.cafe, kept.get("keel.cafe.hidden")]).toEqual([false, "1"]); expect(focus.chat).toHaveBeenCalledWith("chat");
  toggleCafe("chat"); expect([state.cafe, kept.size]).toEqual([true, 0]);
});
it("over a terminal it changes nothing for chats, and typing leaves it", () => {
  toggleCafe("term"); expect([state.cafe, state.cafeOver, kept.size]).toEqual([true, true, 0]);
  focusTyping("term"); expect(state.cafeOver).toBe(false); expect(focus.terminal).toHaveBeenCalled();
});
it("typing in a chat leaves the café where it is", () => { focusTyping("chat"); expect(state.cafe).toBe(true); expect(focus.chat).toHaveBeenCalled(); });
