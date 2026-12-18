// A disclosure stays attached to its first call as virtual rows arrive and history shifts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { applyFrames } from "../reduce";
import { chatRows, useChatRows } from "./chat-rows";

const shape = (n: number) => ["turn", ...Array.from({ length: n }, (_, i) => `c:${i}`)].join("\u0001");

it("preserves a reader's open first call at 1, 2 and 19 steps without mounting closed rows", () => {
  const single = chatRows("lane", shape(1), new Set())[1];
  const opened = new Set([single.single!]);
  for (const n of [2, 19]) {
    const closed = chatRows("lane", shape(n), new Set());
    expect(closed.map((row) => row.step)).toEqual(["prompt", "g:0", "end"]);
    expect(closed[1].key).toBe(single.single);
    const live = chatRows("lane", shape(n), opened);
    expect(live[2].key).toBe(single.key);
    expect(live.slice(2, -1).map((r) => r.step)).toEqual(Array.from({ length: n }, (_, i) => `c:${i}`));
  }
});

it("never carries an open group to another lane or turn with the same call IDs", () => {
  const current = chatRows("lane", shape(2), new Set())[1];
  const opened = new Set([current.key]);
  const earlier = shape(2).replace("turn", "earlier");
  const rows = chatRows("lane", [earlier, shape(2)].join("\u0002"), opened);
  expect(rows.filter((r) => r.run).map((r) => r.run?.open)).toEqual([false, true]);
  expect(chatRows("other", shape(2), opened)[1].run?.open).toBe(false);
});

it("restores each lane's disclosure choices together with its scroll position on remount", () => {
  const { turns } = applyFrames({ turns: [] }, [
    { op: "open", turn: "t", prompt: "Check" },
    { op: "call", turn: "t", id: "a", tool: "Read" },
    { op: "call", turn: "t", id: "b", tool: "Read" },
  ]);
  let view!: ReturnType<typeof useChatRows>;
  function Probe({ lane }: { lane: string }) {
    view = useChatRows(lane, turns);
    return null;
  }
  const visit = (lane: string) => {
    renderToStaticMarkup(createElement(Probe, { lane }));
    return view;
  };
  const first = visit("reading");
  first.disclose(first.rows[1].key, true);
  first.remember({ ranges: [], scrollTop: 230 });
  expect(visit("elsewhere").rows[1].run?.open).toBe(false);
  const back = visit("reading");
  expect(back.snapshot?.scrollTop).toBe(230);
  expect(back.rows.map((row) => row.step)).toEqual(["prompt", "g:a", "c:a", "c:b", "end"]);
  back.disclose(back.rows[1].key, false);
  expect(visit("reading").rows[1].run?.open).toBe(false);
});
