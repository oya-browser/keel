// Keep expanded calls individually virtualized. Streaming a token only invalidates its own turn.
import { useCallback, useMemo, useState } from "react";
import type { StateSnapshot } from "react-virtuoso";
import type { Turn } from "../reduce";
import { toolRuns, visibleSteps } from "../tool-runs";

const TURN = "\u0002";
const STEP = "\u0001";
const shapes = new WeakMap<Turn, string>();
// Switching lanes remounts Chat. A measured scroll offset belongs to the same expanded rows.
const positions = new Map<string, { snapshot?: StateSnapshot; opened?: ReadonlySet<string> }>();

function shapeOf(turn: Turn): string {
  let shape = shapes.get(turn);
  if (shape === undefined) {
    shape = [turn.id, ...visibleSteps(turn)].join(STEP);
    shapes.set(turn, shape);
  }
  return shape;
}

/** Keep row keys independent of list position as history arrives and groups open. */
export interface Row {
  turn: number;
  key: string;
  step: string;
  run?: { ids: string[]; open: boolean };
  // A reader can open the first call before the second exists. Keep it visible on promotion.
  single?: string;
}

/** Produce a compact row list while leaving the source steps intact for replay and expansion. */
export function chatRows(lane: string, shape: string, opened: ReadonlySet<string>): Row[] {
  return (shape ? shape.split(TURN) : []).flatMap((one, turn) => {
    const [id, ...steps] = one.split(STEP);
    const row = (step: string): Row => ({ turn, step, key: JSON.stringify([lane, id, step]) });
    const rows = [row("prompt")];
    for (const part of toolRuns(steps)) {
      if (typeof part === "string") { rows.push(row(part)); continue; }
      const group = row(`g:${part[0]}`);
      if (part.length === 1) {
        rows.push({ ...row(`c:${part[0]}`), single: group.key });
        continue;
      }
      const open = opened.has(group.key);
      rows.push({ ...group, run: { ids: part, open } });
      if (open) for (const call of part) rows.push(row(`c:${call}`));
    }
    return [...rows, row("end")];
  });
}

/** Store disclosure choices above the virtual list so scrolling cannot reset them. */
export function useChatRows(lane: string, turns?: Turn[]) {
  const [saved] = useState(() => positions.get(lane));
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => saved?.opened ?? new Set());
  const shape = useMemo(() => (turns ?? []).map(shapeOf).join(TURN), [turns]);
  const rows = useMemo(() => chatRows(lane, shape, opened), [lane, shape, opened]);
  const remember = useCallback((snapshot: StateSnapshot) => {
    positions.set(lane, { ...positions.get(lane), snapshot });
  }, [lane]);
  const disclose = useCallback((key: string, open: boolean) => {
    const position = positions.get(lane);
    if (!!position?.opened?.has(key) === open) return;
    const next = new Set(position?.opened);
    if (open) next.add(key); else next.delete(key);
    positions.set(lane, { ...position, opened: next });
    setOpened(next);
  }, [lane]);
  return { rows, disclose, remember, snapshot: saved?.snapshot };
}
