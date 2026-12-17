// Fit the grid to xterm's own box, which already excludes the surrounding frame's padding.
const FEWEST = { cols: 20, rows: 6 };

/** Keep the final row fully visible and leave a column for rounding wider mobile glyphs. */
export function terminalGrid(box: Pick<DOMRect, "width" | "height">, wide: number, tall: number) {
  return {
    cols: Math.max(FEWEST.cols, Math.floor(box.width / wide) - 1),
    rows: Math.max(FEWEST.rows, Math.floor(box.height / tall)),
  };
}
