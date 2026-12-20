// What an agent writes is drawn as formatted text, and half-written or hostile text stays text.
import type { ComponentChildren, VNode } from "preact";
import { expect, test } from "vitest";
import { formatted } from "../src/markdown";
import { asked } from "../src/turn";

/** The drawn tree with just enough of a DOM's questions to ask it, since the tests run without one. */
class Drawn {
  constructor(readonly nodes: ComponentChildren[]) {}
  private walk(node: ComponentChildren, into: VNode[]) {
    if (Array.isArray(node)) return node.forEach((n) => this.walk(n, into));
    if (!node || typeof node !== "object" || !("props" in node)) return;
    // A code block is a component of its own (it carries the Copy button); what it draws for
    // the code is a `pre` holding it, and that is what these tests ask about.
    const code = typeof node.type === "function" ? (node.props as { code?: unknown }).code : undefined;
    if (typeof code === "string") return void into.push({ ...node, type: "pre", props: { children: code } } as VNode);
    into.push(node);
    this.walk((node.props as { children?: ComponentChildren }).children, into);
  }
  all(tag: string): Drawn[] {
    const found: VNode[] = [];
    this.walk(this.nodes, found);
    return found.filter((n) => n.type === tag || (tag === "heading" && (n.props as { role?: string }).role === "heading")).map((n) => new Drawn([n]));
  }
  get text(): string {
    const say = (n: ComponentChildren): string => (Array.isArray(n) ? n.map(say).join("") : n && typeof n === "object" && "props" in n ? say((n.props as { children?: ComponentChildren }).children) : n === null || n === undefined || typeof n === "boolean" ? "" : String(n));
    return say(this.nodes);
  }
  attr(name: string): unknown {
    return ((this.nodes[0] as VNode).props as Record<string, unknown>)[name];
  }
  /** This element's own child elements. */
  get children(): Drawn[] {
    const kids = ((this.nodes[0] as VNode).props as { children?: ComponentChildren }).children;
    return (Array.isArray(kids) ? kids.flat() : [kids]).filter((k) => k && typeof k === "object" && "props" in k).map((k) => new Drawn([k]));
  }
}

const drawn = (text: string) => new Drawn(formatted(text));

test("headings, emphasis, inline code and links are elements, not symbols", () => {
  const el = drawn("## Plan\n\nRun **all** the *tests* with `make check`, see [docs](https://example.com/a) or https://example.com/b.");
  expect(el.all("heading")[0].text).toBe("Plan");
  expect(el.all("strong")[0].text).toBe("all");
  expect(el.all("em")[0].text).toBe("tests");
  expect(el.all("code")[0].text).toBe("make check");
  expect(el.all("a").map((a) => a.attr("href"))).toEqual(["https://example.com/a", "https://example.com/b"]);
  expect(el.text).not.toMatch(/[*#`]/);
});

test("lists nest by indent and keep a wrapped line with its item", () => {
  const el = drawn("- one\n  - inner\n- two\n  continued\n\n1. first\n2. second");
  const [outer, inner] = el.all("ul");
  expect(outer.children.length).toBe(2);
  expect(inner.text).toBe("inner");
  expect(outer.children[1].text).toBe("two continued");
  expect(el.all("ol")[0].children.length).toBe(2);
});

test("a table is a table, and code keeps its symbols", () => {
  const el = drawn("| File | State |\n|---|---|\n| `a.ts` | **done** |\n\n```ts\nconst a = **b**;\n```");
  expect(el.all("th").map((th) => th.text)).toEqual(["File", "State"]);
  expect(el.all("td")[0].all("code")[0].text).toBe("a.ts");
  expect(el.all("pre")[0].text).toBe("const a = **b**;");
});

test("text still streaming in is drawn as far as it goes", () => {
  expect(drawn("so **this is not closed").text).toBe("so **this is not closed");
  expect(drawn("```\nhalf a block").all("pre")[0].text).toBe("half a block");
});

test("nothing an agent writes becomes markup or a link that is not a web address", () => {
  const el = drawn("<img src=x onerror=alert(1)> [x](javascript:alert(1))");
  expect(el.all("img")).toEqual([]);
  expect(el.all("a")).toEqual([]);
  expect(el.text).toContain("<img src=x");
});

test("a prompt is shown as the person wrote it, with its pictures counted", () => {
  expect(asked('<pasted_content id="df84">\nWhat is this?\n\nAttached files in this checkout (read them):\n.keel/attachments/1-photo.jpg\n</pasted_content id="df84">')).toEqual({ words: "What is this?", pictures: 1 });
  expect(asked("What is this? Attached files in this checkout (read them): .keel/attachments/1-a.jpg .keel/attachments/2-b.jpg")).toEqual({ words: "What is this?", pictures: 2 });
  expect(asked("Just words")).toEqual({ words: "Just words", pictures: 0 });
});

test("a changed file is one letter, and a commit says how long ago", async () => {
  const { ago, letter, scoped } = await import("../src/changes");
  // A lane with no checkout of its own asks with no `wt`, and still a well-formed query.
  expect(scoped("/api/git/diff", {}, { path: "a b.txt" })).toBe("/api/git/diff?path=a+b.txt");
  expect(scoped("/api/git/status", {})).toBe("/api/git/status");
  expect(scoped("/api/git/log", { wt: "fix" }, { n: "5" })).toBe("/api/git/log?wt=fix&n=5");
  expect(letter("??")).toEqual({ mark: "A", kind: "add" });
  expect(letter(" M")).toEqual({ mark: "M", kind: "mod" });
  expect(letter("D ")).toEqual({ mark: "D", kind: "del" });
  expect(letter("R ")).toEqual({ mark: "R", kind: "mod" });
  expect(ago(1000, 1030)).toBe("just now");
  expect(ago(1000, 1000 + 7200)).toBe("2h ago");
  expect(ago(1000, 1000 + 3 * 86_400)).toBe("3d ago");
});

test("a permission to open a web page is answered on the phone, and only a runtime's form is not", async () => {
  const { computerOnly } = await import("../src/cards");
  const card = (more: Record<string, unknown>) => ({ id: "c", lane: "l", tool: "mcp__keel__browser_open", command: "", session_id: "s", input: { url: "https://example.com" }, ...more });
  expect(computerOnly(card({}))).toBe(false);
  expect(computerOnly(card({ provider: "runtime" }))).toBe(true);
  expect(computerOnly(card({ tool: "BrowserChoice", input: { oya: "installed" } }))).toBe(false);
  expect(computerOnly(card({ tool: "ExitPlanMode", input: { plan: "## Do it" } }))).toBe(false);
});

test("the line under the title adds what the title did not say, and never repeats it", async () => {
  const { headline, summary } = await import("../src/home");
  const lane = (id: string, running: boolean) => ({ id, title: id, agent: "", interface: "chat", known: true, isolated: false, elsewhere: false, running });
  const project = { id: "p", name: "p", lanes: [lane("a", false), lane("b", true), lane("c", false)], needs: ["a"] };
  expect(headline([project])).toBe("1 needs you");
  expect(summary([project])).toBe("1 working · 1 idle");
  const quiet = { ...project, needs: [], lanes: [lane("a", false)] };
  expect(headline([quiet])).toBe("All quiet");
  expect(summary([quiet])).toBe("");
});

test("a project with a lane that needs the person or is working is listed above the quiet ones", async () => {
  const { ranked } = await import("../src/home");
  const lane = (id: string, running: boolean) => ({ id, title: id, agent: "", interface: "chat", known: true, isolated: false, elsewhere: false, running });
  const project = (id: string, running: boolean, needs: string[] = []) => ({ id, name: id, lanes: [lane("a", false), lane("b", running)], needs });
  const order = ranked([project("quiet", false), project("busy", true), project("still", false), project("asks", false, ["a"])]).map((p) => p.id);
  expect(order).toEqual(["asks", "busy", "quiet", "still"]);
});

test("a lane at rest says how long ago it last moved, when the computer knows", async () => {
  const { line } = await import("../src/home");
  const lane = { id: "a", title: "a", agent: "", interface: "terminal", known: true, isolated: false, elsewhere: false, running: false };
  expect(line(lane, "idle")).toBe("Terminal · idle");
  expect(line({ ...lane, at: 1000 }, "idle", 1000 + 7200)).toBe("Terminal · 2h ago");
  expect(line({ ...lane, interface: "chat", at: 1000 }, "idle", 1000 + 300)).toBe("Idle · 5m ago");
  expect(line({ ...lane, at: 1000 }, "working", 5000)).toBe("Working…");
});

test("a terminal's emoji-drawn symbols become their plain forms, one for one", async () => {
  const { plain } = await import("../src/glyphs");
  expect(plain("\u23FA I read all four files")).toBe("\u25CF I read all four files");
  // With the emoji selector after it too, and still one cell for one cell.
  expect(plain("\u23FA\uFE0F x")).toBe("\u25CF x");
  expect(plain("plain text stays")).toBe("plain text stays");
});

test("shown pictures stay visible in the prompt count and a literal attachment label remains reusable", () => {
  const words = "The dialog says Attached file: foo. Keep the label.";
  const photo = "\n\nAttached files in this checkout (already shown to you above):\n.keel/attachments/1-x.jpg";
  const refs = '\n\nReferenced files in this checkout (JSON paths):\n["cart.ts"]';
  expect(asked(words + refs + photo)).toEqual({ words, pictures: 1 });
  expect(asked(words)).toEqual({ words, pictures: 0 });
});
