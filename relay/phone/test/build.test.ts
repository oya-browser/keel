// The relay test command builds both pages before these assertions, including lazy chunks.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

test.each(["../../public/pair.html", "../../../mobile/dist/index.html"])("%s boots the app entry even with deferred screens", (page) => {
  const path = join(import.meta.dirname, page);
  const html = readFileSync(path, "utf8");
  expect(html).toMatch(/<script type="module" src="\/assets\/app-[\w-]+\.js">/);
  expect(html).toMatch(/<link rel="stylesheet" href="\/assets\/style-[\w-]+\.css">/);
});

test.each(["../../public/pair.html", "../../../mobile/dist/index.html"])("%s identifies each recoverable Chat asset by its actual hash", (page) => {
  const path = join(import.meta.dirname, page);
  const html = readFileSync(path, "utf8");
  for (const name of ["chat-views", "next-message", "suggestions"]) {
    const file = html.match(new RegExp(`<meta name="${name}" content="(${name}-[A-Z0-9]+\\.js)">`))?.[1];
    expect(file).toBeTruthy();
    expect(readFileSync(join(path, "../assets", file!)).length).toBeGreaterThan(0);
  }
});
