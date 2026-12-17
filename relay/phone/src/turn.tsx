// One turn, as the phone draws it: what was asked, what the agent said, one row per tool call.
import { useMemo, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { Call, Turn } from "../../../desktop/src/reduce";
import { Icon, Spinner, type IconName } from "./icons";
import { Markdown } from "./markdown";

/** How many lines of a call's input or output are drawn before "Show all". */
const GLANCE_LINES = 12;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
/** The path segments kept when a long path is shown by its end. */
const TAIL_PARTS = 2;
/** A quiet run longer than this is folded to one line. */
const FOLD_AFTER = 3;
const GLYPH: Record<Exclude<Call["state"], "running">, IconName> = { ok: "check", failed: "close", interrupted: "pause" };
const STATE_WORD: Record<Call["state"], string> = { running: "Running", ok: "Done", failed: "Failed", interrupted: "Stopped" };

/** Long text behind "Show all". */
export function Clipped({ text, lines = GLANCE_LINES }: { text: string; lines?: number }) {
  const [all, setAll] = useState(false);
  const rows = text.split("\n");
  const long = rows.length > lines;
  return (
    <>
      <pre class="code">{all || !long ? text : `${rows.slice(0, lines).join("\n")}\n…`}</pre>
      {long && !all && <button class="link" onClick={() => setAll(true)}>Show all</button>}
    </>
  );
}

/** What an agent's terminal wraps a pasted message in; never something the person wrote. */
const PASTE_MARK = /<\/?pasted_content[^>]*>\n?/g;
/** How the computer names uploaded files to the agent, after the person's own words. */
const ATTACHED = /\s*Attached files in this checkout \(read them\):\s*((?:\.keel\/attachments\/\S+\s*)+)/;

/** A prompt as the person wrote it: their words, and how many pictures went with them. */
export function asked(prompt: string): { words: string; pictures: number } {
  const plain = prompt.replace(PASTE_MARK, "");
  const files = ATTACHED.exec(plain);
  return { words: (files ? plain.replace(files[0], " ") : plain).trim(), pictures: files ? files[1].trim().split(/\s+/).length : 0 };
}

/** The person's message: their words, with a chip for the pictures they sent. */
function Prompt({ text }: { text: string }) {
  const { words, pictures } = asked(text);
  return (
    <div class="prompt">
      {pictures > 0 && <span class="sent-picture"><Icon name="photo" size={16} />{pictures === 1 ? "Picture" : `${pictures} pictures`}</span>}
      {words}
    </div>
  );
}

/** A long path by its end, which is the part that says which file. */
function tail(subject: string): string {
  const parts = subject.split("/");
  return subject.startsWith("/") && parts.length > TAIL_PARTS + 1 ? `…/${parts.slice(-TAIL_PARTS).join("/")}` : subject;
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** Removed and added lines, as a terminal draws an edit. */
function Diff({ before, after }: { before?: string; after?: string }) {
  // A file's last newline is not a line of its own.
  const lines = (text: string | undefined, kind: string, mark: string) => (text ? text.replace(/\n$/, "").split("\n").map((line) => [kind, `${mark} ${line}`]) : []);
  const rows = [...lines(before, "del", "-"), ...lines(after, "add", "+")];
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, GLANCE_LINES);
  return (
    <>
      <pre class="code diff">{shown.map(([kind, line], i) => <span key={i} class={kind}>{line}{"\n"}</span>)}</pre>
      {rows.length > GLANCE_LINES && !all && <button class="link" onClick={() => setAll(true)}>Show all {rows.length} lines</button>}
    </>
  );
}

/** What a call was asked to do, read from the shape of its input rather than from which agent
 *  made it: a command, an edit, a new file, or anything else as it was given. */
function Asked({ input }: { input: Record<string, unknown> }) {
  const command = str(input.command) ?? str(input.cmd);
  if (command) return <Clipped text={`$ ${command}`} />;
  const before = str(input.old_string) ?? str(input.old_text);
  const after = str(input.new_string) ?? str(input.new_text);
  if (before !== undefined || after !== undefined) return <Diff before={before} after={after} />;
  const content = str(input.content);
  if (content) return <Diff after={content} />;
  const rest = Object.entries(input).filter(([, value]) => value !== undefined && value !== null && value !== "");
  if (!rest.length) return null;
  // One plain value (a path, a pattern, a query) is already the row's subject.
  if (rest.length === 1 && typeof rest[0][1] !== "object") return null;
  return <Clipped text={rest.map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`).join("\n")} />;
}

function CallRow({ call, inside = [] }: { call: Call; inside?: Call[] }) {
  // A failure opens itself: the error is the thing to read.
  const [open, setOpen] = useState(call.state === "failed");
  return (
    <div class={`call ${call.state}`}>
      <button class="call-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class={`glyph ${call.state}`} aria-hidden="true">{call.state === "running" ? <span class="pulse" /> : <Icon name={GLYPH[call.state]} size={12} />}</span>
        <span class="sr">{STATE_WORD[call.state]}: </span>
        <span class="call-tool">{call.tool}</span>
        <span class="call-subject">{call.state === "interrupted" ? "Stopped" : tail(call.subject ?? "")}</span>
        {/* Work handed to another agent says how much it did, before it is opened. */}
        {inside.length > 0 && <span class="call-count">{inside.length} {inside.length === 1 ? "step" : "steps"}</span>}
        <Icon name="forward" size={14} class={`chevron${open ? " open" : ""}`} />
      </button>
      {open && (
        <div class="call-detail">
          {call.input && <Asked input={call.input as Record<string, unknown>} />}
          {inside.length > 0 && <div class="calls inside">{inside.map((child) => <CallRow key={child.id} call={child} />)}</div>}
          {call.output ? <Clipped text={call.output} /> : !inside.length && <p class="dim small">{call.state === "running" ? "Still running." : "No output."}</p>}
        </div>
      )}
    </div>
  );
}

/** A run of consecutive calls. A long quiet one is one line, "6 steps", until it is opened: a
 *  turn's forty reads and greps are not forty rows to scroll past. Anything running or failed
 *  keeps the run open, since that is the part worth seeing. */
function Run({ run, inside }: { run: Call[]; inside(call: Call): Call[] }) {
  const quiet = run.every((call) => call.state === "ok");
  const [open, setOpen] = useState(false);
  const rows = () => run.map((call) => <CallRow key={call.id} call={call} inside={inside(call)} />);
  if (run.length <= FOLD_AFTER || !quiet) return <div class="calls">{rows()}</div>;
  return (
    <div class="calls">
      <button class="call-row fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="glyph ok" aria-hidden="true"><Icon name="check" size={12} /></span>
        <span class="call-tool">{run.length} steps</span>
        <span class="call-subject">{[...new Set(run.map((call) => call.tool))].join(" · ")}</span>
        <Icon name="forward" size={14} class={`chevron${open ? " open" : ""}`} />
      </button>
      {open && rows()}
    </div>
  );
}

function took(ms: number): string {
  const seconds = Math.round(ms / MS_PER_SECOND);
  return seconds < SECONDS_PER_MINUTE ? `${seconds}s` : `${Math.floor(seconds / SECONDS_PER_MINUTE)}m ${seconds % SECONDS_PER_MINUTE}s`;
}

/** The turn's steps in order, with each run of consecutive tool calls drawn as one group. */
function steps(turn: Turn): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let run: Call[] = [];
  // What a call handed to another agent did: the calls that name it as their parent.
  const inside = (call: Call) => (turn.children[call.id] ?? []).map((id) => turn.calls[id]);
  const flush = () => {
    if (run.length) out.push(<Run key={`g${out.length}`} run={run} inside={inside} />);
    run = [];
  };
  for (const step of turn.steps) {
    const id = step.slice(2);
    if (step.startsWith("c:")) {
      const call = turn.calls[id];
      if (call && !call.parent) run.push(call);
      continue;
    }
    const block = turn.blocks[id];
    if (!block?.text.trim()) continue;
    flush();
    out.push(block.kind === "you" ? <Prompt key={step} text={block.text} /> : <Markdown key={step} text={block.text} cls={block.kind === "say" ? "" : "dim"} />);
  }
  flush();
  return out;
}

/** One turn. Drawn again only when that turn changed: the reducer keeps every other turn's
 *  object as it was, so a reply streaming into the last turn costs nothing for the rest. */
export function TurnView({ turn }: { turn: Turn }) {
  return useMemo(() => <TurnBody turn={turn} />, [turn]);
}

function TurnBody({ turn }: { turn: Turn }) {
  const stopped = turn.closed === "interrupted" || turn.closed === "stopped";
  return (
    <article class="turn">
      {turn.prompt && <Prompt text={turn.prompt} />}
      {steps(turn)}
      {turn.failures.map((failure, i) => <p key={i} class="failure" role="alert">The turn failed. {failure.message}</p>)}
      {turn.closed && (
        <p class={`turn-end${stopped ? " stopped" : ""}`}>
          <Icon name={stopped ? "stop" : "check"} size={12} />
          {stopped ? "Stopped" : "Done"}{turn.ms ? ` · ${took(turn.ms)}` : ""}
        </p>
      )}
    </article>
  );
}
