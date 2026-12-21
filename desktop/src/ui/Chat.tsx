// The virtual conversation follows streaming output without taking control of manual scrolling.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mcpDisplay } from "../mcp-display";
import { CHAT_BOTTOM_TOLERANCE } from "../chat-constants";
import { fileCall, previewText, runSummary } from "../tool-runs";
import { useChatRows, type Row } from "./chat-rows";
import { atChatBottom, inspectActivity, returnedToBottom } from "../chat-follow";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { AGENT_NAME, useStore } from "../store";
import { Markdown, Copy } from "./Markdown";
import { Icon } from "./icons";
import { BrandMark } from "./BrandMark";
import { DocumentImage } from "./MarkdownPreview";
import { promptAttachments } from "../prompt-attachments";
import { Working } from "./Working";
import type { Call, Turn } from "../reduce";
import { duration, isAgentWarning, turnFacts } from "../turn-facts";

import { ChatEdit } from "./ChatEdit";
import { describe, toolView, STATE_WORDS, type ToolView } from "../tool-view";
import { Elapsed, fixPrompt, Rewind, stateOf, useTurnFiles } from "./Turn";
import { distinct, signedOut, signIn, signInCommand } from "../sign-in";

type Disclose = (key: string, open: boolean) => void;
const expanded = new Set<string>();
const following = new Map<string, boolean>();

/** Virtualize by step so new output can follow the turn without moving someone reading history. */
export function Chat({ lane }: { lane: string }) {
  // Only the shape of the conversation subscribes here. Tokens update their own block.
  // The turns array changes only when this lane's conversation does; each turn's shape is cached
  // by identity, so a token re-reads one turn rather than serialising all of them — which this
  // used to do on every store update from any lane.
  const turns = useStore((s) => s.lanes[lane]?.conv.turns);
  const { rows, disclose, remember: savePosition, snapshot } = useChatRows(lane, turns);
  const loaded = useStore((s) => s.lanes[lane]?.loaded);
  const running = useStore((s) => s.lanes[lane]?.running);
  const agent = useStore((s) => s.lanes[lane]?.agent);
  const list = useRef<VirtuosoHandle>(null);
  // Rows that existed when the lane opened never animate: Virtuoso remounts a row each time it
  // scrolls back into view, and an old turn rising again on every scroll is noise, not life.
  const born = useRef(rows.length);
  const [bottom, setBottom] = useState(true);
  const follow = useRef(following.get(lane) ?? true);
  const frame = useRef(0);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const scrollerRef = useCallback((node: HTMLElement | Window | null) => setScroller(node instanceof HTMLElement ? node : null), []);
  const stick = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (follow.current) list.current?.scrollToIndex({ index: "LAST", align: "end", behavior: "auto" });
    });
  }, []);
  useEffect(() => {
    if (!scroller) return;
    // Content growth is not a user scroll. Only user input can detach the tail;
    // reaching the bottom (or Jump to latest) attaches it again.
    let previousTop = scroller.scrollTop;
    let afterCollapse = 0;
    const pause = () => {
      cancelAnimationFrame(afterCollapse);
      previousTop = scroller.scrollTop; follow.current = false; following.set(lane, false);
    };
    const resume = () => { follow.current = true; following.set(lane, true); };
    const wheel = (e: WheelEvent) => { if (e.deltaY < 0) pause(); };
    const key = (e: KeyboardEvent) => { if (["ArrowUp", "PageUp", "Home"].includes(e.key)) pause(); };
    const pointer = (e: PointerEvent) => { if (e.target === scroller) pause(); };
    // A click also covers keyboard activation. Pause before Virtuoso measures the new rows.
    const inspect = (e: MouseEvent) => {
      const button = e.target instanceof Element && e.target.closest(".tool-run, .edit-toggle, .chat-activity summary");
      if (!button) return;
      const opening = button.matches('[aria-expanded="false"], details:not([open]) > summary');
      cancelAnimationFrame(afterCollapse);
      afterCollapse = inspectActivity(opening, pause, () => { if (atChatBottom(scroller)) resume(); });
    };
    const scroll = () => {
      if (!follow.current && returnedToBottom(previousTop, scroller)) resume();
      previousTop = scroller.scrollTop;
    };
    scroller.addEventListener("wheel", wheel, { passive: true });
    scroller.addEventListener("touchmove", pause, { passive: true });
    scroller.addEventListener("keydown", key);
    scroller.addEventListener("pointerdown", pointer);
    scroller.addEventListener("click", inspect, true);
    scroller.addEventListener("scroll", scroll, { passive: true });
    const resize = new ResizeObserver(stick);
    resize.observe(scroller);
    stick();
    return () => {
      resize.disconnect(); cancelAnimationFrame(frame.current); cancelAnimationFrame(afterCollapse);
      scroller.removeEventListener("wheel", wheel);
      scroller.removeEventListener("touchmove", pause);
      scroller.removeEventListener("keydown", key);
      scroller.removeEventListener("pointerdown", pointer);
      scroller.removeEventListener("click", inspect, true);
      scroller.removeEventListener("scroll", scroll);
    };
  }, [lane, scroller, stick]);
  const remember = () => list.current?.getState(savePosition);
  if (!rows.length) return <div className="chat-empty" data-reference-target={lane}><div className="chat-empty-mark">{running ? <Working /> : <Icon name="chat" size={24} />}</div>
    <h2>{!loaded ? "Opening your conversation…" : running ? "Starting your agent…" : "What are we building?"}</h2>
    <p>{loaded && !running ? `Work with ${AGENT_NAME[agent ?? "claude"]} in this lane. Ask a question, attach context, or start a task.` : "Your conversation and workspace stay together."}</p>
    {loaded && !running && <span className="small faint">@ for files · / for commands · Shift+Enter for a new line</span>}</div>;
  return <div className="chat-transcript" aria-label="Conversation" data-reference-target={lane}>
    <Virtuoso ref={list} scrollerRef={scrollerRef} data={rows} computeItemKey={(_, row) => row.key}
      {...(snapshot ? { restoreStateFrom: snapshot } : { initialTopMostItemIndex: rows.length - 1 })}
      rangeChanged={remember} isScrolling={(scrolling) => { if (!scrolling) remember(); }}
      followOutput={() => follow.current ? "auto" : false} totalListHeightChanged={stick} atBottomStateChange={setBottom} atBottomThreshold={CHAT_BOTTOM_TOLERANCE}
      increaseViewportBy={300} itemContent={(i, row) => <ChatRow lane={lane} row={row} disclose={disclose} fresh={i >= born.current} streaming={!!running && i === rows.length - 2} />} />
    {!bottom && <button className="chat-jump" onClick={() => { follow.current = true; following.set(lane, true); stick(); }}>Jump to latest ↓</button>}
  </div>;
}

const ChatRow = memo(function ChatRow({ lane, row, fresh, streaming, disclose }: { lane: string; row: Row; fresh: boolean; streaming: boolean; disclose: Disclose }) {
  return <div className={`chat-item${fresh ? " is-fresh" : ""}${streaming ? " is-streaming" : ""}`}>{rowContent(lane, row, disclose)}</div>;
});

function rowContent(lane: string, row: Row, disclose: Disclose) {
  if (row.step === "prompt") return <Prompt lane={lane} index={row.turn} />;
  if (row.step === "end") return <End lane={lane} index={row.turn} />;
  if (row.step.startsWith("b:")) return <Block lane={lane} index={row.turn} step={row.step.slice(2)} />;
  if (row.run) return <ToolRun lane={lane} index={row.turn} {...row.run} toggle={() => disclose(row.key, !row.run?.open)} />;
  return <Activity lane={lane} index={row.turn} id={row.step.slice(2)} legacy={row.step.startsWith("w:")} single={row.single} disclose={disclose} />;
}

/** Results update this summary independently of the virtual row list and conversation text. */
function ToolRun({ lane, index, ids, open, toggle }: { lane: string; index: number; ids: string[]; open: boolean; toggle(): void }) {
  const calls = useStore((s) => s.lanes[lane]?.conv.turns[index]?.calls);
  if (!calls) return null;
  const { counts, target } = runSummary(ids, calls);
  return <div className="chat-row chat-activity">
    <button type="button" className="tool-run" aria-expanded={open} onClick={toggle}>
      <Icon name={open ? "chevron-down" : "chevron-right"} />
      <span className="tool-counts">
        <strong>{ids.length} tool calls</strong>
        {counts.running > 0 && <span className="running"> · {counts.running} running</span>}
        {counts.failed > 0 && <span className="failed"> · {counts.failed} failed</span>}
        {counts.interrupted > 0 && <span> · {counts.interrupted} stopped</span>}
      </span>
      {target && <span className="activity-subject">{target}</span>}
      {counts.ok === ids.length && <ActivityState state="ok" />}
    </button>
  </div>;
}

function Prompt({ lane, index }: { lane: string; index: number }) {
  const prompt = useStore((s) => s.lanes[lane]?.conv.turns[index]?.prompt);
  const ep = useStore((s) => s.projects[s.lanes[lane]?.project ?? ""]?.endpoint);
  const wt = useStore((s) => s.lanes[lane]?.wt);
  const { text, images } = useMemo(() => promptAttachments(prompt ?? ""), [prompt]);
  return <article className="chat-row chat-user"><div className="chat-speaker">You <Copy text={text} /></div>
    {text ? <p>{text}</p> : !images.length && <p>Earlier in the conversation</p>}
    {ep && images.length > 0 && <div className="chat-images">{images.map((path) => <DocumentImage key={path} ep={ep} wt={wt} path={path} alt={path.split("/").pop() ?? ""} revision={0} />)}</div>}
  </article>;
}

function Block({ lane, index, step }: { lane: string; index: number; step: string }) {
  const block = useStore((s) => s.lanes[lane]?.conv.turns[index]?.blocks[step]);
  const first = useStore((s) => s.lanes[lane]?.conv.turns[index]?.steps.find((key) => key.startsWith("b:") && s.lanes[lane]?.conv.turns[index]?.blocks[key.slice(2)]?.kind === "say") === `b:${step}`);
  const agent = useStore((s) => s.lanes[lane]?.agent);
  const key = `${lane}:${index}:${step}`;
  const [open, setOpen] = useState(expanded.has(key));
  // Older saved conversations may contain reasoning items without displayable text.
  if (!block || (block.kind === "think" && !block.text.trim())) return null;
  if (block.kind === "notice") return <div className="chat-row chat-notice" role="note"><span>{block.text}</span></div>;
  if (block.kind === "you") return <article className="chat-row chat-user chat-steer"><div className="chat-speaker">You · while it worked <Copy text={block.text} /></div><p>{block.text}</p></article>;
  return <div className="chat-row">{first && <div className="assistant-speaker"><span><BrandMark size={18} /></span>{AGENT_NAME[agent ?? "claude"]}</div>}{block.kind === "think" ? <details className="chat-thinking" open={open} onToggle={(e) => { setOpen(e.currentTarget.open); if (e.currentTarget.open) expanded.add(key); else expanded.delete(key); }}><summary>Reasoning</summary><Markdown text={block.text} /></details> : <Markdown text={block.text} />}</div>;
}

function preview({ tool, subject, input }: Call) {
  const { verb, object } = describe(tool, subject, input);
  return { verb: previewText(verb), object: previewText(object) };
}

function ActivityState({ state }: { state: Call["state"] }) {
  return <span className={`activity-state ${state}`}>
    {state === "ok" ? <><Icon name="check-circle" /><span className="sr-only">{STATE_WORDS.ok}</span></> : STATE_WORDS[state] ?? state}
  </span>;
}

function Activity({ lane, index, id, legacy, single, disclose }: { lane: string; index: number; id: string; legacy?: boolean; single?: string; disclose?: Disclose }) {
  const paths = useStore((s) => legacy ? s.lanes[lane]?.conv.turns[index]?.written?.[id] : undefined);
  const call = useStore((s) => legacy ? undefined : s.lanes[lane]?.conv.turns[index]?.calls[id]);
  const children = useStore((s) => legacy ? undefined : s.lanes[lane]?.conv.turns[index]?.children[id]);
  const turn = useStore((s) => s.lanes[lane]?.conv.turns[index]?.id);
  const key = JSON.stringify([lane, turn, id, !!legacy]);
  const [open, setOpen] = useState(expanded.has(key));
  const editing = legacy || fileCall(call);
  const view = useMemo(() => !editing && toolView(call?.tool ?? "", call?.input), [editing, call?.tool, call?.input]);
  const toggle = (next: boolean) => {
    setOpen(next);
    if (next) expanded.add(key); else expanded.delete(key);
    if (single) disclose?.(single, next);
  };
  const nested = open && children?.map((child) => <Activity key={child} lane={lane} index={index} id={child} />);
  if (editing) return <ChatEdit call={call} paths={paths} open={open} toggle={() => toggle(!open)}>{nested}</ChatEdit>;
  if (!call || !view) return null;
  const said = preview(call);
  return <div className="chat-row chat-activity"><details open={open} onToggle={(e) => toggle(e.currentTarget.open)}>
    <summary>
      <Icon name={open ? "chevron-down" : "chevron-right"} />
      <span className="activity-verb" title={call.tool}>{said.verb}</span>
      {said.object && <span className="activity-subject">{said.object}</span>}
      <ChildProgress lane={lane} index={index} ids={children} />
      <ActivityState state={call.state} />
    </summary>
    {open && <div className="activity-body">{mcpDisplay(call.tool) && <code className="mcp-identifier">{call.tool}</code>}
      {call.reason && <p>{call.reason}</p>}
      {view.kind === "raw" && call.input && <><Copy text={JSON.stringify(call.input, null, 2)} /><pre tabIndex={0}>{JSON.stringify(call.input, null, 2)}</pre></>}
      {view.kind === "raw" && !call.input && call.subject && said.object && <pre tabIndex={0}>{call.subject}</pre>}
      {view.kind === "command" && <pre className="activity-command" tabIndex={0}>$ {view.command}</pre>}
      {call.output && <><Copy text={call.output} /><pre tabIndex={0}>{call.output}</pre></>}{!!call.cut && <p className="small faint">Output truncated by the agent stream ({call.cut} characters omitted).</p>}
      {nested}</div>}
  </details>{!open && <Glance view={view} />}</div>;
}

/** Keep the plan visible without opening its raw call. */
function Glance({ view }: { view: ToolView }) {
  if (view.kind === "todos") return <ul className="chat-todos">{view.todos.map((t, i) => <li key={i} className={t.status}><span aria-hidden="true">{t.status === "completed" ? "✓" : t.status === "in_progress" ? "◐" : "○"}</span>{t.text}</li>)}</ul>;
  return null;
}

/** A subagent's progress on its own row: how many steps, and the one it is on. */
function ChildProgress({ lane, index, ids }: { lane: string; index: number; ids?: string[] }) {
  const last = useStore((s) => (ids?.length ? s.lanes[lane]?.conv.turns[index]?.calls[ids[ids.length - 1]] : undefined));
  if (!ids?.length) return null;
  const detail = last?.state === "running" && preview(last);
  return <span className="activity-children">{ids.length} {ids.length === 1 ? "step" : "steps"}{detail && ` · ${detail.verb} ${detail.object}`}</span>;
}

/** A command may contain arbitrary project text. Only the daemon's exact abort suffix reports a timeout. */
function stoppedCheck(command?: string | null) {
  return / \(stopped: ran past the \d+-second ceiling\)$/.test(command ?? "") ? "Checks timed out" : "Checks stopped";
}

/** The agent can finish before its project checks. Announce the outcome separately from its clock. */
function Outcome({ turn }: { turn: Turn }) {
  const state = stateOf(turn, false);
  if (state === "checking" || !turn.closed) return <strong className="chat-outcome"><Working />Checking your changes</strong>;
  if (state === "failed" || state === "agent-failed" || turn.closed === "failed") {
    // The shown-error watcher also reads this status independently of the alert above it.
    const visible = turn.failures.filter((f) => !f.history);
    const warningsOnly = state !== "failed" && visible.length > 0 && visible.every((f) => isAgentWarning(f.message));
    return <strong className="chat-outcome error" data-not-ours={warningsOnly || undefined}>
      <Icon name="x-circle" />{state === "failed" ? "Checks failed" : "Failed"}
    </strong>;
  }
  if (turn.gate?.status === "unavailable") return <strong className="chat-outcome"><Icon name="minus-circle" />Check result unavailable</strong>;
  if (turn.gate?.status === "aborted") return <strong className="chat-outcome"><Icon name="minus-circle" />{stoppedCheck(turn.gate.command)}</strong>;
  if (state === "interrupted") return <strong className="chat-outcome"><Icon name="minus-circle" />Stopped</strong>;
  if (turn.closed !== "done" && turn.closed !== "superseded") return <strong className="chat-outcome">{turn.closed}</strong>;
  return <strong className="chat-outcome"><Icon name="check-circle" className="add" />{turn.gate?.status === "passed" ? "Checks passed" : "Done"}</strong>;
}

function CheckPlan({ command }: { command?: string | null }) {
  return <div className="chat-check-plan">Running this project’s automatic checks.
    {command && <code className="chat-check-command">{command}</code>}
  </div>;
}

function TurnStatus({ turn }: { turn: Turn }) {
  const checking = turn.gate?.status === "running";
  const start = turn.gate?.evidence?.started_at;
  const time = checking ? (typeof start === "number" && start > 0 && Number.isFinite(start) && <Elapsed since={start} />) : duration(turn.ms ?? turn.usage?.ms);
  return <span className="chat-turn-status"><span role="status"><Outcome turn={turn} /></span>{time}</span>;
}

/** Keep viewing changes separate from undoing them, including when late file facts arrive. */
function TurnFooter({ lane, index, turn, signedOutOnly }: { lane: string; index: number; turn: Turn; signedOutOnly: boolean }) {
  const files = useTurnFiles(lane, turn.files);
  const count = turn.closed ? files.length : 0;
  const ms = turn.ms ?? turn.usage?.ms;
  const details = turn.commit ? "Saved" : turn.shared ? `Not saved: ${turn.shared}` : "";
  if (signedOutOnly && !count) return null;
  return <div className="chat-turn-meta" title={turnFacts(turn.usage, ms).join(" · ")}>
    <div className="chat-turn-summary">
      {!signedOutOnly && <TurnStatus turn={turn} />}
      {count > 0 && <strong className="chat-file-count">{count} {count === 1 ? "file" : "files"} changed</strong>}
    </div>
    {count > 0 && <div className="chat-turn-actions">
      <button className="chat-see-changes" onClick={() => useStore.setState({ panelTab: "git" })}>See changes <Icon name="arrow-right" /></button>
      {turn.snapshot && <Rewind lane={lane} turn={turn} number={index + 1} plain />}
    </div>}
    {!signedOutOnly && details && <span>{details}</span>}
    {turn.gate?.status === "running" && <CheckPlan command={turn.gate.command} />}
  </div>;
}

/** A turn's failure. A signed-out agent gets the one button that fixes it: its own sign-in, run
 *  in the lane's terminal, since `/login` is not a command a chat turn can run. */
function Failure({ lane, message }: { lane: string; message: string }) {
  const agent = useStore((s) => s.lanes[lane]?.agent ?? "claude");
  if (!signedOut(message)) return <p role="alert" className="error" data-not-ours={isAgentWarning(message) || undefined}>{message}</p>;
  return <div className="chat-signin" data-not-ours>
    <p role="alert" className="error">{AGENT_NAME[agent]} is signed out on this computer.</p>
    <button className="primary" onClick={() => signIn(lane, agent)}>Sign in to {AGENT_NAME[agent]}</button>
    <span className="muted small">Runs <code>{signInCommand(agent)}</code> in the terminal below — finish signing in there, then send again.</span>
  </div>;
}

/** How a turn ended, said the way Lovable would: done, saved, and what to do if something broke.
 *  A failed check offers one button that hands the problems back to the agent. */
function End({ lane, index }: { lane: string; index: number }) {
  const turn = useStore((s) => s.lanes[lane]?.conv.turns[index]);
  const busy = useStore((s) => !!s.lanes[lane]?.running);
  if (!turn) return null;
  const { closed, failures, gate } = turn;
  const broken = gate?.status === "failed";
  const shown = distinct((failures ?? []).filter((f) => !f.history).map((f) => f.message));
  // A turn that only failed because the agent is signed out has said everything in its sign-in
  // card; "Didn't finish in 12s" under it reads as a second, unexplained failure.
  const signedOutOnly = closed === "failed" && shown.length > 0 && shown.every(signedOut);
  return <div className="chat-row chat-end">{shown.map((message) => <Failure key={message} lane={lane} message={message} />)}
    {broken && <div className="chat-broken" role="alert" data-not-ours><strong>Something's broken</strong>
      <button className="primary" disabled={busy} onClick={() => void useStore.getState().send(lane, fixPrompt(gate?.problems))}>Fix it</button>
      {!!gate?.problems?.length && <details><summary>What's broken ({gate.problems.length})</summary><ul>{gate.problems.slice(0, 20).map((p, i) => <li key={i}><code>{p.file}{p.line ? `:${p.line}` : ""}</code> {p.message}</li>)}</ul></details>}</div>}
    {(closed || gate?.status === "running") && <TurnFooter lane={lane} index={index} turn={turn} signedOutOnly={signedOutOnly} />}</div>;
}

