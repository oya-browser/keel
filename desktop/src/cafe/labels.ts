// Where a name or a speech bubble goes in the café, so that every one of them can be read.
export interface Box { x: number; y: number; w: number; h: number }
export const LABEL_GAP = 4, EDGE = 8;
/** Clear space a name needs around its own place before it goes back there, so it does not bounce. */
const RETURN_GAP = 16;
/** Going down covers the face the name belongs to, so it is worth going this much further to avoid. */
const DOWN = 4;

const over = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
/** The free place nearest to `wanted`: above, below or beside whatever is in the way. With no free
 *  place at all it stays where it was wanted, inside the picture. `last` is how far off it was put a
 *  moment ago: it stays on that side while it can, since people crossing would make it hop about. */
export function settle(wanted: Box, taken: Box[], width: number, height: number, last?: { x: number; y: number }): Box {
  const inside = (box: Box): Box => ({ ...box, x: Math.max(EDGE, Math.min(width - box.w - EDGE, box.x)), y: Math.max(EDGE, Math.min(height - box.h - EDGE, box.y)) });
  const start = inside(wanted), free = (box: Box) => !taken.some((other) => over(box, other)), moved = last && (last.x || last.y) ? last : undefined;
  if (free(start) && (!moved || free({ x: start.x - RETURN_GAP, y: start.y - RETURN_GAP, w: start.w + 2 * RETURN_GAP, h: start.h + 2 * RETURN_GAP }))) return start;
  if (moved) { const kept = inside({ ...start, x: start.x + moved.x, y: start.y + moved.y }); if (free(kept)) return kept; }
  const xs = [start.x, ...taken.flatMap((other) => [other.x - start.w - LABEL_GAP, other.x + other.w + LABEL_GAP])];
  const ys = [start.y, ...taken.flatMap((other) => [other.y - start.h - LABEL_GAP, other.y + other.h + LABEL_GAP])];
  const far = (box: Box) => Math.hypot(box.x - start.x, box.y > start.y ? (box.y - start.y) * DOWN : start.y - box.y);
  return xs.flatMap((x) => ys.map((y) => inside({ ...start, x, y }))).filter(free).sort((a, b) => far(a) - far(b))[0] ?? start;
}
