// The Markdown an agent writes, drawn as text a person reads: headings, emphasis, lists, tables,
// quotes and code. A small parser of its own because the desktop's renderer is larger than this
// page's whole budget. It builds elements and never sets HTML, so nothing an agent writes runs.
import type { ComponentChildren } from "preact";
import { useMemo } from "preact/hooks";
import { CodeHeader } from "./chat-copy";

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** Spaces of indent that put a list item one level deeper. */
const NEST = 2;
/** The deepest heading the phone sets apart; deeper ones read as the last of these. */
const DEEPEST_HEADING = 4;
/** Inline marks, tried in this order at each position: code first, so nothing inside it is read. */
const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*|__([^\s_](?:[\s\S]*?[^\s_])?)__|~~([^~]+)~~|\*([^\s*](?:[^*]*?[^\s*])?)\*|\b_([^\s_](?:[^_]*?[^\s_])?)_\b|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?])/g;

/** Only a web address is made a link: anything else an agent writes stays text. */
const safe = (url: string) => /^https?:\/\//i.test(url);

function link(text: ComponentChildren, url: string, key: number) {
  return safe(url) ? <a key={key} href={url} target="_blank" rel="noopener noreferrer">{text}</a> : text;
}

/** One line's emphasis, code and links. A mark left open, as while text streams in, stays text. */
export function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const key = m.index;
    if (m[2] !== undefined) out.push(<code key={key}>{m[2]}</code>);
    else if (m[3] ?? m[4]) out.push(<strong key={key}>{inline(m[3] ?? m[4])}</strong>);
    else if (m[5]) out.push(<del key={key}>{inline(m[5])}</del>);
    else if (m[6] ?? m[7]) out.push(<em key={key}>{inline(m[6] ?? m[7])}</em>);
    else if (m[8]) out.push(link(inline(m[8]), m[9], key));
    else out.push(link(m[10], m[10], key));
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

type Item = { depth: number; ordered: boolean; text: string };

/** Items as nested lists: an item indented past the one before it opens a list inside it. */
function list(items: Item[], key: number): ComponentChildren {
  const depth = items[0].depth;
  const rows: ComponentChildren[] = [];
  for (let i = 0; i < items.length; ) {
    let end = i + 1;
    while (end < items.length && items[end].depth > depth) end++;
    rows.push(<li key={i}>{inline(items[i].text)}{end > i + 1 && list(items.slice(i + 1, end), i)}</li>);
    i = end;
  }
  return items[0].ordered ? <ol key={key}>{rows}</ol> : <ul key={key}>{rows}</ul>;
}

/** The blocks of `text`, in order. Reads line by line and never throws on half-written text. */
function blocks(text: string): ComponentChildren[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: ComponentChildren[] = [];
  let i = 0;
  const take = (test: (line: string) => boolean) => {
    const from = i;
    while (i < lines.length && test(lines[i])) i++;
    return lines.slice(from, i);
  };
  while (i < lines.length) {
    const line = lines[i];
    const key = i;
    const fence = FENCE.exec(line);
    if (fence) {
      i++;
      // An unclosed fence, as while code streams in, runs to the end.
      const code = take((l) => !l.trimStart().startsWith(fence[1]));
      i++;
      out.push(<CodeBlock key={key} code={code.join("\n")} />);
    } else if (!line.trim()) i++;
    else if (HEADING.test(line)) {
      const [, marks, words] = HEADING.exec(line)!;
      out.push(<p key={key} class={`h h${Math.min(marks.length, DEEPEST_HEADING)}`} role="heading" aria-level={marks.length}>{inline(words)}</p>);
      i++;
    } else if (RULE.test(line)) {
      out.push(<hr key={key} />);
      i++;
    } else if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      i += 2;
      const body = take((l) => TABLE_ROW.test(l)).map(cells);
      out.push(
        <div key={key} class="table">
          <table>
            <thead><tr>{head.map((cell, c) => <th key={c}>{inline(cell)}</th>)}</tr></thead>
            <tbody>{body.map((row, r) => <tr key={r}>{head.map((_, c) => <td key={c}>{inline(row[c] ?? "")}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
    } else if (QUOTE.test(line)) {
      out.push(<blockquote key={key}>{blocks(take((l) => QUOTE.test(l)).map((l) => QUOTE.exec(l)![1]).join("\n"))}</blockquote>);
    } else if (ITEM.test(line)) {
      const items: Item[] = [];
      // A line indented under an item is more of that item, not a new paragraph.
      while (i < lines.length && (ITEM.test(lines[i]) || (items.length && /^\s+\S/.test(lines[i])))) {
        const item = ITEM.exec(lines[i]);
        if (item) items.push({ depth: Math.floor(item[1].length / NEST), ordered: /\d/.test(item[2]), text: item[3] });
        else items[items.length - 1].text += ` ${lines[i].trim()}`;
        i++;
      }
      out.push(list(items, key));
    } else {
      // A paragraph runs until a blank line or the start of another kind of block.
      const starts = (at: number) => !lines[at].trim() || FENCE.test(lines[at]) || HEADING.test(lines[at]) || RULE.test(lines[at]) || QUOTE.test(lines[at]) || ITEM.test(lines[at]) || (TABLE_ROW.test(lines[at]) && TABLE_RULE.test(lines[at + 1] ?? ""));
      i++;
      while (i < lines.length && !starts(i)) i++;
      out.push(<p key={key}>{inline(lines.slice(key, i).join("\n"))}</p>);
    }
  }
  return out;
}

/** Code has its own scroll area and a separate, stationary copy button. */
function CodeBlock({ code }: { code: string }) {
  return (
    <div class="codeblock">
      <CodeHeader text={code} label="Code" />
      <pre class="code" tabIndex={0}>{code}</pre>
    </div>
  );
}

/** `text` as its formatted blocks. */
export const formatted = (text: string) => blocks(text);

/** An agent's words, formatted. Parsed again only when the words change. */
export function Markdown({ text, cls = "" }: { text: string; cls?: string }) {
  const drawn = useMemo(() => blocks(text), [text]);
  return <div class={`prose ${cls}`}>{drawn}</div>;
}
