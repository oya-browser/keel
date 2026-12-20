// Offer only paths in this checkout and commands the current runtime actually advertised.
import { useEffect, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { suggestFile } from "../../../desktop/src/chat-constants";
import type { Controller } from "./controller";

const LIMIT = 8;
interface Entry { dir: boolean; path: string; children?: Entry[] }
type Token = { value: string; start: number; end: number };

/** Replace the whole token at the caret without discarding either side of the draft. */
export function tokenAt(text: string, caret: number): Token | undefined {
  const value = /(?:^|\s)([@/][^\s]*)$/.exec(text.slice(0, caret))?.[1];
  if (!value) return;
  return { value, start: caret - value.length, end: caret + (text.slice(caret).match(/^\S*/)?.[0].length ?? 0) };
}

/** A selected suggestion only edits the field. Even a slash command still needs an explicit send. */
export function insert(text: string, token: Token, choice: string) {
  const before = text.slice(0, token.start) + choice;
  const rest = text.slice(token.end);
  return { text: before + (/^\s/.test(rest) ? "" : " ") + rest, caret: before.length + 1 };
}

/** Traverse the existing project tree only on demand. Never insert a control character from a path. */
export async function files(app: Pick<Controller, "read">, wt?: string, signal?: AbortSignal) {
  const nodes = await app.read<Entry[]>("/api/tree" + (wt ? "?" + new URLSearchParams({ wt }) : ""), signal);
  const paths: string[] = [];
  const visit = (node: Entry) => {
    if (node.dir) node.children?.forEach(visit);
    else if (typeof node.path === "string" && suggestFile(node.path) && !/[\r\n\t]/.test(node.path)) paths.push("@" + node.path);
  };
  nodes.forEach(visit);
  return paths;
}

/** Match desktop's case-insensitive completion limit without rendering a whole repository. */
export function matches(values: string[], token: string) {
  const query = token.toLowerCase();
  const choices: string[] = [];
  for (const value of values) {
    if (value.toLowerCase().includes(query)) choices.push(value);
    if (choices.length === LIMIT) break;
  }
  return choices;
}

/** The composer owns this memory-only cache for the lifetime of the active lane. */
export interface PathCache { current?: { wt?: string; paths: Promise<string[]>; request: AbortController } }

/** Reuse in-flight reads across edits. Neither stale successes nor failures replace a new checkout. */
export function fileList(cache: PathCache, app: Pick<Controller, "read">, wt?: string) {
  if (cache.current && cache.current.wt === wt) return cache.current.paths;
  cache.current?.request.abort();
  const request = new AbortController();
  const paths = files(app, wt, request.signal);
  cache.current = { wt, paths, request };
  void paths.catch(() => { if (cache.current?.paths === paths) cache.current = undefined; });
  return paths;
}

interface Props {
  app: Controller;
  wt?: string;
  commands?: string[];
  cache: PathCache;
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  caret: number;
  write(text: string): void;
  dismiss(): void;
}

function usePaths({ app, wt, cache }: Props, enabled: boolean) {
  const [paths, set] = useState<string[] | "failed">();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    set(undefined);
    const read = fileList(cache, app, wt);
    void read.then((result) => active && set(result), () => active && set("failed"));
    return () => { active = false; };
  }, [enabled, app, wt, attempt]);
  return { paths, again: () => retry(attempt + 1) };
}

/** Native editing, including Return for a newline, wins when there is no active suggestion. */
export function Suggestions(props: Props) {
  const { text, field, caret, dismiss, write } = props;
  const token = tokenAt(text, caret);
  const file = token?.value.startsWith("@") ?? false;
  const { paths, again } = usePaths(props, file);
  const values = file ? Array.isArray(paths) ? paths : [] : props.commands ?? [];
  const choices = token ? matches(values, token.value) : [];
  const [index, select] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const pick = (value: string) => {
    const el = field.current;
    if (!el || el.value !== text || el.selectionStart !== caret || el.selectionEnd !== caret || !token) return dismiss();
    const next = insert(text, token, value);
    write(next.text);
    dismiss();
    el.focus();
    queueMicrotask(() => el.setSelectionRange(next.caret, next.caret));
  };
  useEffect(() => {
    const el = field.current;
    const key = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (el?.selectionStart !== caret || el.selectionEnd !== caret || el.value !== text) return dismiss();
      if (event.key === "Escape") dismiss();
      else if (event.key === "Enter" && !event.shiftKey && choices[index]) pick(choices[index]);
      else if (choices.length && ["ArrowDown", "ArrowUp"].includes(event.key))
        select((index + (event.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length);
      else return;
      event.preventDefault();
    };
    el?.addEventListener("keydown", key);
    return () => el?.removeEventListener("keydown", key);
  });
  useEffect(() => select(0), [token?.value]);
  useEffect(() => { list.current?.children[index]?.scrollIntoView({ block: "nearest" }); }, [index]);
  if (file && paths === "failed") return <p class="queue-note" role="status">Couldn’t load files. <button class="link" onClick={again}>Try again</button></p>;
  if (file && !paths) return <p class="queue-note" role="status">Loading files…</p>;
  if (!choices.length) return null;
  return <div class="suggestions" ref={list} role="group" aria-label={file ? "Files" : "Commands"}>
    {choices.map((choice, i) => <button key={choice} class={i === index ? "chosen" : ""}
      onPointerDown={(e) => e.preventDefault()} onClick={() => pick(choice)}>{choice}</button>)}
  </div>;
}
