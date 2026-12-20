// Pin the width and keyboard contracts shared by Chat and approval cards.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const styles = readFileSync(join(import.meta.dirname, "../src/app.css"), "utf8");

test("lets landscape replies fill the turn without widening approval plans", () => {
  const reply = styles.match(/\.reply\s*>\s*\.prose[^{}]*\{([^}]+)\}/)?.[1] ?? "";
  const shared = styles.match(/^\.prose\s*\{([^}]+)\}/m)?.[1] ?? "";
  expect(reply).toMatch(/max-width:\s*none\b/);
  expect(shared).toMatch(/max-width:\s*65ch\b/);
});

test("a long draft with the keyboard open leaves room for an approval and its command", () => {
  const composer = styles.match(/\.kb \.dock \+ \.message-composer\s*\{([^}]+)\}/)?.[1] ?? "";
  const reserved = Number(composer.match(/--approval-space:\s*(\d+)px/)?.[1]);
  // Measured at 320px wide with the decision title wrapping to two lines.
  const header = 60;
  const commandAndTitle = 90;
  const actions = 56;
  expect(reserved).toBeGreaterThanOrEqual(header + commandAndTitle + actions);
  expect(composer).toContain("var(--tall, 100dvh) - var(--approval-space)");
  expect(styles).toMatch(/\.kb \.dock \+ \.message-composer \.message-field\s*\{[^}]*display: flex/);
  expect(styles).toMatch(/\.kb \.card-actions button\.wide\s*\{[^}]*min-height: var\(--row\)/);
});
