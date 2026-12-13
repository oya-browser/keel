// Oya Factory's mark is two rounded squares, lime behind and the theme's foreground in front —
// never the browser's two rings — at the requested size, with no tile.
import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BrandMark } from "./BrandMark";

it("draws two offset rounded squares in lime and the theme's foreground at the requested size", () => {
  const html = renderToStaticMarkup(<BrandMark size={32} />);
  expect(html).toContain('width="32" height="32" viewBox="0 0 512 512"');
  expect(html).toContain('<rect x="153.5" y="153.5" width="292" height="292" rx="71" stroke="var(--lime)" stroke-width="61"');
  expect(html).toContain('<rect x="66.5" y="66.5" width="292" height="292" rx="71" stroke="var(--text)" stroke-width="61"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).not.toContain("<circle");
});
