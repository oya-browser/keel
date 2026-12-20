// One turn on the phone, with expandable runs of work between messages.
import { useMemo, useState } from "preact/hooks";
import { mcpDisplay } from "../../../desktop/src/mcp-display";
import { fileCall, previewText, runSummary, toolRuns, visibleSteps } from "../../../desktop/src/tool-runs";
import type { Call, Turn } from "../../../desktop/src/reduce";
import { Icon, OyaMark, type IconName } from "./icons";
import { Markdown } from "./markdown";
import { ChatEdit } from "./edits";
import { CodeHeader, Copy } from "./chat-copy";
import { TurnOutcome } from "./turn-outcome";

/** How many lines of a call's input or output are drawn before "Show all". */
const GLANCE_LINES = 12;
/** The path segments kept when a long path is shown by its end. */
const TAIL_PARTS = 2;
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
const ATTACHED = /\s*Attached files in this checkout \((?:read them|already shown to you above)\):\s*((?:\.keel\/attachments\/\S+\s*)+)/;

/** A prompt as the person wrote it: their words, and how many pictures went with them. */
export function asked(prompt: string): { words: string; pictures: number } {
  const plain = prompt.replace(PASTE_MARK, "");
  const files = ATTACHED.exec(plain);
  const paths = files?.[1].trim().split(/\s+/) ?? [];
  const words = plain.replace(ATTACHED, " ")
    .replace(/\s+Attached file: \.keel\/attachments\/\S+/g, "")
    .replace(/\n\nReferenced files in this checkout \(JSON paths\):\n\[.*\]\s*$/, "").trim();
  const images = paths.filter((path) => /\.(?:avif|gif|jpe?g|png|webp)$/i.test(path));
  return { words, pictures: new Set(images).size };
}

interface Actions {
  agent?: string;
  changes?(): void;
  draft?(words: string): void;
}

/** Only the words travel back to the draft. Uploaded files belong to the original message. */
function Prompt({ text, during, draft }: Actions & { text: string; during?: boolean }) {
  const { words, pictures } = asked(text);
  return <div class="user-message">
    <div class="speaker">
      <strong>{during ? "You · while it worked" : "You"}</strong>
      {words && draft && <button class="reuse" onClick={() => draft(words)}>Reuse</button>}
      {words && <Copy text={words} label="prompt" />}
    </div>
    <p class="prompt">
      {pictures > 0 && <span class="sent-picture"><Icon name="photo" size={16} />{pictures === 1 ? "Picture" : `${pictures} pictures`}</span>}
      {words || (!pictures && "Earlier in the conversation")}
    </p>
  </div>;
}

function Reasoning({ text }: { text: string }) {
  const [open, toggle] = useState(false);
  return <div class="reasoning">
    <button aria-expanded={open} onClick={() => toggle(!open)}>
      <Icon name="forward" size={14} class={open ? "open" : ""} />Reasoning
    </button>
    {open && <Markdown cls="dim" text={text} />}
  </div>;
}

/** A long path by its end, which is the part that says which file. */
function tail(subject: string): string {
  const parts = subject.split("/");
  return subject.startsWith("/") && parts.length > TAIL_PARTS + 1 ? `…/${parts.slice(-TAIL_PARTS).join("/")}` : subject;
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** File changes have their own disclosure. Keep commands and other arguments readable here. */
function Asked({ input }: { input: Record<string, unknown> }) {
  const command = str(input.command) ?? str(input.cmd);
  if (command) return <Clipped text={`$ ${command}`} />;
  const rest = Object.entries(input).filter(([, value]) => value !== undefined && value !== null && value !== "");
  if (!rest.length) return null;
  // One plain value (a path, a pattern, a query) is already the row's subject.
  if (rest.length === 1 && typeof rest[0][1] !== "object") return null;
  return <Clipped text={rest.map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`).join("\n")} />;
}

function Glyph({ state }: { state: Call["state"] }) {
  return <span class={`glyph ${state}`} aria-hidden="true">{state === "running" ? <span class="pulse" /> : <Icon name={GLYPH[state]} size={12} />}</span>;
}

function CallRow({ turn, call, onSingle }: { turn: Turn; call: Call; onSingle?(open: boolean): void }) {
  // A failure opens itself: the error is the thing to read.
  const [open, setOpen] = useState(call.state === "failed");
  const inside = turn.children[call.id] ?? [];
  const children = inside.length > 0 && <div class="calls inside">{inside.map((id) => turn.calls[id] && <CallRow key={id} turn={turn} call={turn.calls[id]} />)}</div>;
  if (fileCall(call)) return <ChatEdit key={call.id} call={call}>{children}</ChatEdit>;
  const mcp = mcpDisplay(call.tool, call.subject);
  const subject = mcp?.target ?? call.subject;
  return (
    <div class={`call ${call.state}`}>
      <button class="call-row" aria-expanded={open} onClick={() => { setOpen(!open); onSingle?.(!open); }}>
        <Glyph state={call.state} />
        <span class="sr">{STATE_WORD[call.state]}: </span>
        <span class="call-tool">{mcp?.label ?? call.tool}</span>
        <span class="call-subject">{call.state === "interrupted" ? "Stopped" : previewText(tail(subject))}</span>
        {/* Work handed to another agent says how much it did, before it is opened. */}
        {inside.length > 0 && <span class="call-count">{inside.length} {inside.length === 1 ? "step" : "steps"}</span>}
        <Icon name="forward" size={14} class={`chevron${open ? " open" : ""}`} />
      </button>
      {open && (
        <div class="call-detail">
          {mcp && <code>{call.tool}</code>}
          {call.reason && <p>{call.reason}</p>}
          {!call.input?.command && !call.input?.cmd && subject && <Clipped text={subject} />}
          {call.input && <Asked input={call.input as Record<string, unknown>} />}
          {children}
          {call.output ? <><CodeHeader label="Output" text={call.output} /><Clipped text={call.output} /></> : !inside.length && <p class="dim small">{call.state === "running" ? "Still running." : "No output."}</p>}
          {!!call.cut && <p class="dim small">Output truncated by the agent stream ({call.cut} characters omitted).</p>}
        </div>
      )}
    </div>
  );
}

/** A single call can already be open when a second call arrives. Keep that reader's place. */
function Run({ turn, ids }: { turn: Turn; ids: string[] }) {
  const [open, setOpen] = useState(false);
  const single = ids.length === 1;
  const { counts, state, target } = runSummary(ids, turn.calls);
  return (
    <div class="calls">
      {!single && <button class="call-row fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Glyph state={state} />
        <span class="run-info">
          <span class="run-counts">
            <strong>{ids.length} tool calls</strong>
            {counts.running > 0 && <span> · {counts.running} running</span>}
            {counts.failed > 0 && <span class="failed"> · {counts.failed} failed</span>}
            {counts.interrupted > 0 && <span> · {counts.interrupted} stopped</span>}
          </span>
          {target && <span class="call-subject">{target}</span>}
        </span>
        <Icon name="forward" size={14} class={`chevron${open ? " open" : ""}`} />
      </button>}
      {(single || open) && ids.map((id) => <CallRow key={id} call={turn.calls[id]} turn={turn} onSingle={single ? setOpen : undefined} />)}
    </div>
  );
}

/** Label the first reply while preserving the journal order of tool runs, notices and edits. */
function steps(turn: Turn, { agent, draft }: Actions) {
  const visible = visibleSteps(turn);
  const first = visible.find((step) => step.startsWith("b:") && turn.blocks[step.slice(2)]?.kind === "say");
  const reply = () => visible.flatMap((key) => {
    const block = key.startsWith("b:") && turn.blocks[key.slice(2)];
    return block && block.kind === "say" ? [block.text] : [];
  }).join("\n\n");
  return toolRuns(visible).map((step) => {
    if (Array.isArray(step)) return <Run key={`g:${step[0]}`} ids={step} turn={turn} />;
    const id = step.slice(2);
    if (step.startsWith("w:")) return <ChatEdit key={step} paths={turn.written?.[id]} />;
    if (step.startsWith("e:")) return <CallRow key={step} turn={turn} call={turn.calls[id]} />;
    const block = turn.blocks[id];
    if (block.kind === "you") return <Prompt key={step} text={block.text} draft={draft} during />;
    if (block.kind === "notice") return <p key={step} class="chat-notice" role="note">{block.text}</p>;
    if (block.kind === "think") return <Reasoning key={step} text={block.text} />;
    return <div key={step} class="reply">
      {step === first && <div class="speaker">
        <strong><OyaMark size={18} />{agent || "Agent"}</strong>
        <Copy text={reply} label="reply" />
      </div>}
      <Markdown text={block.text} />
    </div>;
  });
}

/** Preserve unchanged turn objects while the last reply grows. */
export function TurnView({ turn, agent, draft, changes }: Actions & { turn: Turn }) {
  return useMemo(() => (
    <article class="turn">
      {turn.prompt && <Prompt text={turn.prompt} draft={draft} />}
      {steps(turn, { agent, draft })}
      {turn.failures.filter((f) => !f.history).map((failure, i) =>
        <p key={i} class="failure" role="alert">{failure.message}</p>)}
      <TurnOutcome turn={turn} changes={changes} draft={draft} />
    </article>
  ), [turn, agent, draft, changes]);
}

/** Load the transcript once for the whole lane, including any inline edit previews. */
export function TurnList({ turns, ...actions }: Actions & { turns: Turn[] }) {
  return <>{turns.map((turn) => <TurnView key={turn.id} turn={turn} {...actions} />)}</>;
}
