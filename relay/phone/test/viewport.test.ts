// A resize burst should never fit xterm more than once per frame, even while the keyboard pans.
import { expect, test, vi } from "vitest";
import { watchViewport } from "../src/viewport";

test("a keyboard animation measures only the latest height and does not repeatedly scroll", () => {
  const view = Object.assign(new EventTarget(), { height: 780, offsetTop: 0, scale: 1 });
  const requestAnimationFrame = vi.fn((_fn: FrameRequestCallback) => 11);
  const win = { innerHeight: 780, visualViewport: view, requestAnimationFrame, cancelAnimationFrame: vi.fn(), scrollTo: vi.fn() };
  const root = { style: { setProperty: vi.fn() }, classList: { toggle: vi.fn() } };
  const stop = watchViewport(win as unknown as Window, root as unknown as HTMLElement);
  view.height = 620;
  view.dispatchEvent(new Event("resize"));
  view.height = 415;
  view.dispatchEvent(new Event("scroll"));
  expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
  requestAnimationFrame.mock.calls[0][0](0);
  expect(root.style.setProperty.mock.calls).toEqual([["--tall", "780px"], ["--tall", "415px"]]);
  expect(root.classList.toggle.mock.calls).toEqual([["kb", false], ["kb", true]]);
  expect(win.scrollTo).not.toHaveBeenCalled();
  view.offsetTop = 70;
  view.dispatchEvent(new Event("scroll"));
  requestAnimationFrame.mock.calls[1][0](16);
  expect(win.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0);
  expect(root.style.setProperty).toHaveBeenCalledTimes(2);
  view.dispatchEvent(new Event("resize"));
  stop!();
  expect(win.cancelAnimationFrame).toHaveBeenCalledWith(11);
});

test("pinch zoom does not hide tabs or change the terminal grid, and normal sizing resumes", () => {
  const view = Object.assign(new EventTarget(), { height: 780, offsetTop: 0, scale: 1 });
  const requestAnimationFrame = vi.fn((_fn: FrameRequestCallback) => 11);
  const win = { innerHeight: 780, visualViewport: view, requestAnimationFrame, scrollTo: vi.fn() };
  const root = { style: { setProperty: vi.fn() }, classList: { toggle: vi.fn() } };
  const stop = watchViewport(win as unknown as Window, root as unknown as HTMLElement);
  view.height = 390;
  view.scale = 2;
  view.dispatchEvent(new Event("resize"));
  requestAnimationFrame.mock.calls[0][0](0);
  expect(root.style.setProperty).toHaveBeenCalledTimes(1);
  expect(root.classList.toggle).toHaveBeenCalledTimes(1);
  view.scale = 1;
  view.dispatchEvent(new Event("resize"));
  requestAnimationFrame.mock.calls[1][0](0);
  expect(root.classList.toggle).toHaveBeenLastCalledWith("kb", true);
  stop?.();
});
