// Chat and approval plans share a Markdown renderer, but only replies fill a wide lane.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const styles = readFileSync(join(import.meta.dirname, "../src/app.css"), "utf8");

test("lets landscape replies fill the turn without widening approval plans", () => {
  const reply = styles.match(/\.turn\s*>\s*\.prose\s*\{([^}]+)\}/)?.[1] ?? "";
  const shared = styles.match(/^\.prose\s*\{([^}]+)\}/m)?.[1] ?? "";
  expect(reply).toMatch(/max-width:\s*none\b/);
  expect(shared).toMatch(/max-width:\s*65ch\b/);
});
