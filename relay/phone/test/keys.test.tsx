// A stationary key grid recognizes intentional taps and never turns a cancelled drag into a key.
import type { VNode } from "preact";
import { expect, test, vi } from "vitest";
import { Keys, pressed } from "../src/keys";

interface Button { children: unknown; "aria-label"?: string; disabled: boolean; onClick(e: object): void }

function shortcuts(focused: boolean, disabled = false) {
  const keyboard = vi.fn();
  const press = vi.fn();
  const photo = vi.fn();
  const toolbar = Keys({ press, keyboard, photo, disabled, focused, ctrl: false, setCtrl() {}, more: false, expand() {} });
  const controls = (toolbar.props as { children: VNode<Button>[] }).children;
  const buttons = controls.filter(Boolean).map((b) => b.props);
  return { keyboard, press, photo, buttons };
}
const click = () => ({ currentTarget: { dataset: {} }, detail: 1 } as unknown as MouseEvent);

test("the six fixed keys keep Photo, Keyboard and Enter available without a swipe", () => {
  const first = shortcuts(false);
  expect(first.buttons).toHaveLength(6);
  expect(first.buttons[1].children).toBeTruthy();
  first.buttons[0].onClick(click());
  expect(first.photo).toHaveBeenCalledOnce();
  first.buttons[1].onClick(click());
  expect(first.keyboard).toHaveBeenCalledWith(true);
  expect(first.press).not.toHaveBeenCalled();
  const second = shortcuts(true);
  expect(second.buttons[1].children).toBe("Done");
  second.buttons[5].onClick(click());
  expect(second.press.mock.calls).toEqual([["enter"]]);
  second.buttons[1].onClick(click());
  expect(second.keyboard).toHaveBeenCalledWith(false);
});

test("a disconnected terminal disables all keys", () => {
  expect(shortcuts(false, true).buttons.every((b) => b.disabled)).toBe(true);
});

test("dragging vertically or canceling a press suppresses the resulting click", () => {
  const act = vi.fn();
  const events = pressed(act);
  const tap = click();
  const touch = (y: number) => ({ ...tap, preventDefault() {}, clientX: 12, clientY: y } as PointerEvent);
  events.onPointerDown(touch(45));
  events.onPointerMove(touch(20));
  events.onClick(tap);
  events.onPointerDown(touch(45));
  events.onPointerCancel(touch(45));
  events.onClick(tap);
  expect(act).not.toHaveBeenCalled();
  events.onPointerDown(touch(45));
  events.onClick(tap);
  expect(act).toHaveBeenCalledOnce();
});
