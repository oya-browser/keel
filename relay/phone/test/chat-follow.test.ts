// Model the scroller's clamped offsets without depending on a particular browser or keyboard.
import { expect, test, vi } from "vitest";
import { followChat } from "../src/chat-follow";

function fixture() {
  let top = 0;
  const turn = { top: 10, getBoundingClientRect() { return { top: this.top, bottom: this.top + 100 }; } };
  const el = {
    hidden: false, clientHeight: 200, scrollHeight: 500,
    get scrollTop() { return top; },
    set scrollTop(value) { top = Math.min(value, this.scrollHeight - this.clientHeight); },
    getBoundingClientRect: () => ({ top: 0 }), querySelectorAll: () => [turn], contains: () => true,
  };
  const show = vi.fn();
  const follow = followChat(show);
  const pane = el as unknown as HTMLElement;
  follow.layout(pane, false);
  return { el, follow, show, pane, turn };
}

test("late content and keyboard resize follow only while the reader remains at the end", () => {
  const { el, follow, pane, show } = fixture();
  expect(el.scrollTop).toBe(300);
  el.scrollHeight += 100;
  el.clientHeight -= 20;
  follow.size(pane);
  expect(el.scrollTop).toBe(420);
  el.scrollTop--;
  follow.scroll(pane);
  follow.size(pane);
  el.scrollHeight += 100;
  follow.size(pane);
  expect(el.scrollTop).toBe(419);
  expect(show).toHaveBeenLastCalledWith(true);
  follow.jump(pane);
  expect(el.scrollTop).toBe(520);
  expect(show).toHaveBeenLastCalledWith(false);
});

test("disclosures pause following and returning to the end resumes it", () => {
  const { el, follow, pane } = fixture();
  follow.pause();
  el.scrollHeight += 200;
  follow.size(pane);
  expect(el.scrollTop).toBe(300);
  el.scrollTop = 500;
  follow.scroll(pane);
  el.hidden = true;
  el.scrollHeight += 200;
  follow.size(pane);
  expect(el.scrollTop).toBe(500);
  el.hidden = false;
  follow.layout(pane, false);
  expect(el.scrollTop).toBe(700);
});

test("prepending history keeps the visible turn anchored while other content grows", () => {
  const { el, follow, pane, turn } = fixture();
  el.scrollTop = 20;
  follow.scroll(pane);
  follow.hold(pane);
  el.scrollHeight += 500;
  turn.top += 400;
  follow.layout(pane, true);
  expect(el.scrollTop).toBe(20);
  follow.layout(pane, false);
  expect(el.scrollTop).toBe(420);
});

test("closing suggestions can clamp the scroll offset before resize, without pausing the next reply", () => {
  const { el, pane, follow, show } = fixture();
  el.clientHeight -= 90;
  follow.size(pane);
  expect(el.scrollTop).toBe(390);
  el.clientHeight += 90;
  el.scrollTop = 300;
  follow.scroll(pane);
  follow.size(pane);
  el.scrollHeight += 130;
  follow.layout(pane, false);
  expect(el.scrollTop).toBe(430);
  expect(show).toHaveBeenLastCalledWith(false);
});
