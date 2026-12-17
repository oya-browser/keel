// The two pinned terminal buttons must work without viewport events and survive narrow screens.
import type { VNode } from "preact";
import { expect, test, vi } from "vitest";
import { Keys } from "../src/keys";

interface Button { children: string; disabled: boolean; onClick(): void }

function shortcuts(focused: boolean, disabled = false) {
  const keyboard = vi.fn();
  const press = vi.fn();
  const toolbar = Keys({ press, keyboard, disabled, focused, ctrl: false, setCtrl() {} });
  const buttons = (toolbar.props as { children: VNode<Button>[] }).children;
  return { keyboard, press, toggle: buttons[0].props, enter: buttons.at(-1)!.props };
}

test("Keyboard and Done change focus and only Enter sends a key", () => {
  const first = shortcuts(false);
  expect(first.toggle.children).toBe("Keyboard");
  first.toggle.onClick();
  expect(first.keyboard).toHaveBeenCalledWith(true);
  expect(first.press).not.toHaveBeenCalled();
  const second = shortcuts(true);
  expect(second.toggle.children).toBe("Done");
  second.enter.onClick();
  expect(second.press.mock.calls).toEqual([["enter"]]);
  second.toggle.onClick();
  expect(second.keyboard).toHaveBeenCalledWith(false);
});

test("a disconnected terminal disables both pinned controls", () => {
  const keys = shortcuts(false, true);
  expect(keys.toggle.disabled).toBe(true);
  expect(keys.enter.disabled).toBe(true);
});
