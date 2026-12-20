// Keep the last reply visible through streaming, lazy imports and keyboard resizes until the reader leaves it.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { atChatBottom, inspectActivity, returnedToBottom } from "../../../desktop/src/chat-follow";
import type { LaneView } from "./fold";

type Anchor = { node: Element; top: number; fromEnd: number };

/** Track the first visible turn even if older journal pages replace its DOM node. */
function anchor(el: HTMLElement): Anchor | undefined {
  const top = el.getBoundingClientRect().top;
  const turns = Array.from(el.querySelectorAll(".turn"));
  const index = turns.findIndex((turn) => turn.getBoundingClientRect().bottom > top);
  if (index < 0) return;
  return { node: turns[index], top: turns[index].getBoundingClientRect().top - top, fromEnd: turns.length - index };
}

function restore(el: HTMLElement, held: Anchor) {
  const node = el.contains(held.node) ? held.node : el.querySelector(`.turn:nth-last-child(${held.fromEnd})`);
  if (node) el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - held.top;
}

/** A resize changes the bottom without expressing user intent. Only a return scroll can reattach. */
export function followChat(show: (away: boolean) => void) {
  let pinned = true;
  let previous = 0;
  let lastEnd = 0;
  let held: Anchor | undefined;
  const measure = (el: HTMLElement) => {
    previous = el.scrollTop;
    lastEnd = el.scrollHeight - el.clientHeight;
    show(!atChatBottom(el));
  };
  const size = (el: HTMLElement) => {
    if (el.hidden || held) return;
    if (pinned) el.scrollTop = el.scrollHeight;
    measure(el);
  };
  const scroll = (el: HTMLElement) => {
    if (el.hidden) return;
    if (held) held = anchor(el) ?? held;
    // Closing suggestions or the keyboard can clamp scrollTop before ResizeObserver fires.
    // Keep following through that clamp, but respect even a tiny upward gesture at fixed size.
    const clamped = el.scrollHeight - el.clientHeight < lastEnd && atChatBottom(el);
    if (el.scrollTop < previous && !clamped) pinned = false;
    if (!pinned && returnedToBottom(previous, el)) pinned = true;
    measure(el);
  };
  const layout = (el: HTMLElement, loading: boolean) => {
    if (el.hidden || (held && loading)) return;
    if (held) {
      restore(el, held);
      held = undefined;
      pinned = atChatBottom(el);
    }
    size(el);
  };
  return {
    size, scroll, layout,
    hold(el: HTMLElement) { held = anchor(el); },
    pause() { pinned = false; },
    jump(el: HTMLElement) { held = undefined; pinned = true; size(el); },
    collapsed(el: HTMLElement) { if (el.hidden) return; if (atChatBottom(el)) pinned = true; measure(el); },
  };
}

/** Observe the content too. A chunk arriving late can change scrollHeight without resizing the pane. */
export function useFollow(view: LaneView, visible: boolean, limit: number, cards: number) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [behind, setBehind] = useState(false);
  const [follow] = useState(() => followChat(setBehind));
  const afterCollapse = useRef(0);
  useLayoutEffect(() => {
    if (visible && scroller.current) follow.layout(scroller.current, view.paging === "loading");
  }, [view, visible, limit, cards]);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const sized = new ResizeObserver(() => follow.size(el));
    sized.observe(el);
    sized.observe(content.current!);
    return () => { sized.disconnect(); cancelAnimationFrame(afterCollapse.current); };
  }, []);
  const inspect = (event: MouseEvent) => {
    const button = event.target instanceof Element && event.target.closest("button[aria-expanded], .call-detail .link");
    if (!button) return;
    cancelAnimationFrame(afterCollapse.current);
    const opening = !button.matches('[aria-expanded="true"]');
    afterCollapse.current = inspectActivity(opening, follow.pause, () => follow.collapsed(scroller.current!));
  };
  return {
    scroller, content, behind, inspect,
    hold: () => follow.hold(scroller.current!),
    scrolled: () => follow.scroll(scroller.current!),
    toBottom: () => follow.jump(scroller.current!),
    wheel: (event: WheelEvent) => { if (event.deltaY < 0) follow.pause(); },
  };
}
