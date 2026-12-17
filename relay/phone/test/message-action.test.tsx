// Test the primary composer action without a microphone or a network connection.
import type { VNode } from "preact";
import { expect, test, vi } from "vitest";
import { composerTaps, MessageAction } from "../src/message-action";
import { MicButton, type Mic } from "../src/voice";

const mic = { supported: true, listening: false, toggle: vi.fn() } as unknown as Mic;
const initial = { mic, online: true, composed: false, sending: false, ready: false, queue: false, adding: false, send: vi.fn() };
interface Action { "aria-label": string; disabled: boolean; onClick(): void; children: unknown }

test("synchronous queue confirmation cannot submit an outgoing draft twice", async () => {
  const taps = composerTaps();
  expect(taps.begin()).toBe(true);
  taps.sent();
  taps.end();
  expect(taps.begin()).toBe(false);
  await Promise.resolve();
  expect(taps.begin()).toBe(true);
});

test("a second tap after Send never starts recording but a deliberate later tap does", async () => {
  vi.useFakeTimers();
  try {
    const taps = composerTaps();
    const toggle = vi.fn();
    taps.begin();
    taps.sent();
    taps.end();
    await vi.advanceTimersByTimeAsync(165);
    taps.dictate({ ...mic, toggle });
    expect(toggle).not.toHaveBeenCalled();
    taps.dictate({ ...mic, toggle, listening: true });
    expect(toggle).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(300);
    taps.dictate({ ...mic, toggle });
    expect(toggle).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

test("only the microphone appears until a draft or picture exists", () => {
  expect(MessageAction(initial)?.type).toBe(MicButton);
  expect(MessageAction({ ...initial, mic: { ...mic, supported: false } })).toBeNull();
});

test("interim speech always retains Stop dictating, including during a disconnect", () => {
  const listening = { ...mic, listening: true };
  const action = MessageAction({ ...initial, online: false, composed: true, mic: listening });
  expect(action?.type).toBe(MicButton);
  expect(action?.props).toMatchObject({ disabled: false });
});

test("a composed message uses the Send action, while a deferred one labels Queue visibly", () => {
  const props = { ...initial, composed: true, ready: true, send: vi.fn() };
  const action = MessageAction(props) as VNode<Action>;
  expect(action.props["aria-label"]).toBe("Send");
  action.props.onClick();
  expect(props.send).toHaveBeenCalledOnce();
  const queue = MessageAction({ ...props, queue: true }) as VNode<Action>;
  expect(queue.props.children).toBe("Queue");
  expect(queue.props["aria-label"]).toBe("Queue");
});

test.each([{ sending: true }, { adding: true }, { composed: true }])("an unavailable Send never becomes Stop", (flags) => {
  const action = MessageAction({ ...initial, ...flags }) as VNode<Action>;
  expect(action.props.disabled).toBe(true);
  expect(action.props["aria-label"]).not.toBe("Stop");
});
