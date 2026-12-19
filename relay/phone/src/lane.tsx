// The third screen: one lane's turns, the cards holding it, and the composer: a terminal lane's
// types into the computer's terminal; a lane running outside Oya Factory says to type there.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { inspectActivity } from "../../../desktop/src/chat-follow";
import { Card } from "./cards";
import { Pictures, type Picture } from "./pictures";
import { canSteer } from "./steer";
import { deferred } from "./deferred";
import { emptyChat, laneState, readOnly, typed, waiting, type Controller, type LaneInfo, type Open, type State } from "./controller";
import { STATE_WORD } from "./home";
import { Icon, Mark, Spinner, type IconName } from "./icons";
import { TurnView } from "./turn";
import { MicNote, Speaking, useMic } from "./voice";
import { composerTaps, MessageAction } from "./message-action";
import { hush, unlock } from "./speak";
import { Waiting } from "./waiting";
import { awaitingChecks } from "./previews";
import { hasNewActivity, type LaneView } from "./fold";
import { RECENT_TURNS } from "./lane-read";

const Changes = deferred("Changes", () => import("./changes").then((m) => m.Changes));

/** How close to the bottom still counts as being at the bottom, in pixels. */
const NEAR_BOTTOM = 80;
/** What a developer says to an agent most often, offered above an empty field. */
const PROMPTS = ["Continue", "Run the checks", "Summarise what changed", "Commit this"];
/** What the empty field says, by the lane's state and the connection's. It names no agent:
 *  whether words can join a running turn is the computer's to say, and it says so if not. */
function placeholder(state: ReturnType<typeof laneState>, online: boolean): string {
  if (!online) return "Write a draft";
  return state === "needs" ? "Answer the card above" : "Message";
}

/** The field, its pictures and its button. In a terminal lane the words are typed into the
 *  computer's terminal, and Stop is the key a person would press there. */
function Composer({ open, app, online, chat, seed, check, lane }: { lane?: LaneInfo; check(): void; open: Open; app: Controller; online: boolean; chat: boolean; seed?: { words: string; n: number } }) {
  const [text, setText] = useState(() => chat ? app.drafts.read(open.scope) : "");
  const [unsaved, setUnsaved] = useState(false);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [adding, setAdding] = useState(false);
  const [refused, setRefused] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [taps] = useState(composerTaps);
  // A reopened composer can still show the draft of a request started on the previous visit.
  const resumedSend = useRef(chat && open.sending);
  useEffect(() => {
    if (open.sending || !resumedSend.current) return;
    resumedSend.current = false;
    setText(app.drafts.read(open.scope));
  }, [open.sending]);
  const [declined, decline] = useState("");
  const immediate = online && chat && declined !== text && canSteer(open, lane, text, pictures.length);
  const composed = !!text.trim() || pictures.length > 0;
  const deferred = chat && (!online || !!open.queued.length || (composed && open.view.running && !immediate));
  const write = (next: string) => {
    setText(next);
    decline("");
    setRefused("");
    if (chat) setUnsaved(!app.drafts.write(open.scope, next));
  };
  const mic = useMic(() => text, write);
  useLayoutEffect(() => {
    const field = box.current;
    if (!field || CSS.supports("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [text, composed, deferred, mic.listening, adding, open.sending]);
  // Words offered from elsewhere in the lane land in the field, to be read and sent by hand.
  useEffect(() => {
    if (!seed) return;
    write(text ? `${text}\n${seed.words}` : seed.words);
    box.current?.focus();
  }, [seed?.n]);
  const send = async () => {
    if (!ready || !box.current || box.current.value !== text || !taps.begin()) return;
    mic.abort();
    hush();
    unlock();
    setRefused("");
    const files = pictures.map(({ path, name, mime }) => ({ path, name, mime }));
    try {
      if (immediate) {
        const result = await app.steer(text);
        if (result === "declined") return decline(text);
        if (result === "blocked") return setRefused("Chat changed. Check your message and try again.");
      } else {
        const sent = chat ? app.queue(text, files) : await app.send(text, files);
        if (!sent) {
          const current = app.store.get().open;
          if (!current?.failed && !current?.storageFailed && !current?.previews?.some((p) => p.unconfirmed))
            setRefused("Couldn’t send. Check the connection and try again.");
          return;
        }
      }
      if (!box.current) return;
      taps.sent();
      setPictures([]);
      if (box.current.value === text) {
        if (immediate) setText("");
        else write("");
      }
    } finally {
      taps.end();
      box.current?.focus();
    }
  };
  const add = async (file: File | undefined) => {
    if (!file) return;
    setAdding(true);
    setRefused("");
    try {
      const { shrink } = await import("./attach");
      const bytes = await shrink(file);
      if (!box.current || app.store.get().open?.scope !== open.scope) return;
      const kept = await app.attach(bytes, "photo.jpg");
      if (kept) setPictures((now) => [...now, { ...kept, bytes }]);
      else if (box.current && !app.store.get().open?.failed) setRefused("Picture didn’t upload. Check the connection and try again.");
    } catch {
      setRefused("That file could not be read as a picture.");
    } finally {
      setAdding(false);
    }
  };
  const full = awaitingChecks(open.previews);
  const recovering = !chat && app.store.get().recovering?.has(open.scope);
  const ready = !recovering && !open.sending && !adding && !full && (online || (open.canQueue === true && !pictures.length)) && composed;
  const failure = recovering ? "Open the terminal before sending." : full ? "Check the terminal and dismiss a command before sending more." :
    open.failed ?? open.previews?.find((m) => m.unconfirmed)?.unconfirmed;
  return (
    <footer class="composer message-composer">
      {failure && <p class="failure" role="alert">{failure}{!chat && <button class="link" onClick={check}>Check terminal</button>}</p>}
      {(open.storageFailed || unsaved) && <p class="failure" role="alert">Couldn’t save on this phone.</p>}
      {refused && <p class="failure" role="alert">{refused}</p>}
      {open.view.error && !open.view.running && <p class="failure" role="alert">{open.view.error}</p>}
      <p class="sr" role="status">{open.sending ? "Sending…" : ""}</p>
      {chat && !text && app.drafts.legacy(open.lane) && (
        <div class="read-error">
          <span>Older draft found. Check this is the right chat.</span>
          <button class="link" onClick={() => {
            const saved = app.drafts.restore(open.scope, open.lane);
            if (saved) { setText(saved); box.current?.focus(); }
            else setUnsaved(true);
          }}>Restore</button>
        </div>
      )}
      {declined && <p class="queue-note" role="status">Couldn’t join this turn. {open.view.running ? "Queue it for the next one." : "Send as a new message."}</p>}
      {online && deferred && ready && !declined && <p class="queue-note">{open.queued.length ? "Follows earlier messages." : "Sends when this turn finishes."}</p>}
      <Speaking />
      <MicNote mic={mic} />
      <Waiting open={open} app={app} online={online} chat={chat} />
      {/* With nothing typed and nothing running: the things said most often, one tap from the
          field. They fill it; the person reads and sends. */}
      {online && !text && !pictures.length && !open.view.conv.turns.length && !open.view.running && !waiting(open).length && (
        <div class="prompts" role="group" aria-label="Saved prompts">
          {PROMPTS.map((words) => <button key={words} disabled={!online} onClick={() => (write(words), box.current?.focus())}>{words}</button>)}
        </div>
      )}
      <Pictures pictures={pictures} adding={adding} remove={(path) => setPictures((now) => now.filter((p) => p.path !== path))} />
      {!online && !open.canQueue && composed && <p class="queue-note" role="status">Reconnect to send this message.</p>}
      {!online && open.canQueue && <p class="queue-note">{pictures.length ? "Reconnect to send pictures." : "Sends when this lane is open and connected."}</p>}
      <div class="message-row">
        <input ref={picker} class="sr" type="file" accept="image/*" tabIndex={-1} aria-hidden="true" onChange={(e) => { const input = e.target as HTMLInputElement; void add(input.files?.[0]); input.value = ""; }} />
        <div class="compose message-field">
          <button class="attach" aria-label="Attach a picture" disabled={!online || recovering || adding || open.sending} onClick={() => picker.current?.click()}><Icon name="photo" size={24} /></button>
          <textarea
            ref={box}
            aria-label="Message"
            placeholder={mic.listening ? "Listening…" : placeholder(laneState(undefined, undefined, open), online)}
            rows={1}
            value={text}
            readOnly={open.sending}
            onInput={(e) => { if (mic.listening && (e as InputEvent).isTrusted) mic.abort(); write((e.target as HTMLTextAreaElement).value); }}
          />
        </div>
        <MessageAction mic={{ ...mic, toggle: () => taps.dictate(mic) }} online={online} composed={composed} ready={ready} sending={open.sending}
          adding={adding} queue={deferred} send={() => void send()} />
      </div>
    </footer>
  );
}

/** In place of the composer on a lane running outside Oya Factory: only the computer types. */
function Watching({ open, lane, app }: { open: Open; lane: LaneInfo; app: Controller }) {
  const where = lane.interface === "terminal" ? "Terminal lane" : "Outside Oya Factory";
  return (
    <footer class="composer">
      {open.failed && <p class="failure" role="alert">{open.failed}</p>}
      <Waiting open={open} app={app} online={false} chat={false} />
      <p class="watching"><Icon name={lane.interface === "terminal" ? "terminal" : "laptop"} size={16} />{open.asking ? "Waiting for your answer on the computer" : `${where} · type on the computer`}</p>
    </footer>
  );
}

/** The first card waiting, docked above the composer so its buttons are never under it. */
function Dock({ open, app, online }: { open: Open; app: Controller; online: boolean }) {
  const cards = waiting(open);
  const first = cards[0];
  useEffect(() => {
    // A new card says so to a screen reader, but never takes the keyboard from someone typing.
    if (!first || document.activeElement instanceof HTMLTextAreaElement) return;
    document.getElementById(`card-${first.id}`)?.focus({ preventScroll: true });
  }, [first?.id]);
  if (!first) return null;
  return (
    <fieldset class="dock" disabled={!online}>
      <Card key={first.id} card={first} answer={app.answer} send={async (text) =>
        app.store.get().open?.scope === open.scope && app.send(text)} />
      {cards.length > 1 && <p class="more">{cards.length - 1} more waiting</p>}
    </fieldset>
  );
}

/** Follows the bottom only while the person is at the bottom, including when the dock, a
 *  "Show all" or the growing field makes the turns shorter without a scroll. */
function useFollow(view: LaneView, tab: Tab, limit: number, cards: number) {
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const visible = useRef(view);
  const [behind, setBehind] = useState(false);
  const pin = () => {
    const el = scroller.current;
    if (el && !el.hidden) el.scrollTop = el.scrollHeight;
  };
  // Anchor to the first visible message, independent of any reply growing below it.
  const held = useRef<{ node: Element; top: number; fromEnd: number } | undefined>(undefined);
  const hold = () => {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const turns = Array.from(el.querySelectorAll(".turn"));
    const i = turns.findIndex((turn) => turn.getBoundingClientRect().bottom > top);
    if (i >= 0) held.current = { node: turns[i], top: turns[i].getBoundingClientRect().top - top, fromEnd: turns.length - i };
  };
  // Before paint, so a lane opens at its end rather than being seen scrolling there.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || el.hidden) return;
    const activity = hasNewActivity(visible.current, view);
    visible.current = view;
    if (held.current) {
      if (view.paging === "loading") return;
      const { node, top, fromEnd } = held.current;
      const anchor = el.contains(node) ? node : el.querySelector(`.turn:nth-last-child(${fromEnd})`);
      if (anchor) el.scrollTop += anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - top;
      held.current = undefined;
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    } else if (atBottom.current) pin();
    else if (activity) setBehind(true);
  }, [view, tab, limit, cards]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sized = new ResizeObserver(() => atBottom.current && pin());
    sized.observe(el);
    return () => sized.disconnect();
  }, []);
  const scrolled = () => {
    const el = scroller.current;
    if (!el || el.hidden) return;
    if (held.current) hold();
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    if (atBottom.current) setBehind(false);
  };
  const toBottom = () => {
    atBottom.current = true;
    setBehind(false);
    pin();
  };
  // Keep the disclosure under the reader's finger when the next message arrives.
  const afterCollapse = useRef(0);
  useEffect(() => () => cancelAnimationFrame(afterCollapse.current), []);
  const inspect = (event: MouseEvent) => {
    const button = event.target instanceof Element && event.target.closest(".call-row");
    if (!button) return;
    cancelAnimationFrame(afterCollapse.current);
    const opening = button.matches('[aria-expanded="false"]');
    afterCollapse.current = inspectActivity(opening, () => { atBottom.current = false; }, scrolled);
  };
  return { scroller, scrolled, behind, toBottom, hold, inspect };
}

type Tab = "chat" | "terminal" | "browser" | "changes";

const TAB_ICON: Record<Tab, IconName> = { chat: "chat", terminal: "terminal", browser: "globe", changes: "diff" };

/** The lane's views, as a switch at the bottom of the screen where a thumb is: arrow keys move
 *  between them, as on a tab list. */
function Tabs({ tabs, tab, choose }: { tabs: [Tab, string][]; tab: Tab; choose(tab: Tab): void }) {
  const move = (e: KeyboardEvent, by: number) => {
    if (!(e.target instanceof HTMLButtonElement)) return;
    e.preventDefault();
    const index = (tabs.findIndex(([id]) => id === tab) + by + tabs.length) % tabs.length;
    choose(tabs[index][0]);
    (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
  };
  return (
    <nav class="lane-tabs glass" role="tablist" aria-label="Lane views" onKeyDown={(e) => (e.key === "ArrowRight" ? move(e, 1) : e.key === "ArrowLeft" ? move(e, -1) : undefined)}>
      {/* Home is always one tap away, wherever in the lane the person is: not a view of the
          lane, so it is a link beside the tabs rather than one of them. */}
      <a class="home-link" href="#home" role="link" aria-label="All lanes">
        <Icon name="home" size={20} />
        <span>Home</span>
      </a>
      {tabs.map(([id, label]) => (
        <button key={id} role="tab" aria-selected={id === tab} tabIndex={id === tab ? 0 : -1} onClick={() => choose(id)}>
          <Icon name={TAB_ICON[id]} size={20} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

/** The terminal view, fetched the first time its tab is opened: it is most of what the page
 *  would otherwise weigh, and nobody approving a command needs it first. */
function LiveTerminal(props: { app: Controller; lane: LaneInfo; online: boolean; view(): void }) {
  const [Pane, setPane] = useState<typeof import("./terminal").default>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    import("./terminal").then((loaded) => setPane(() => loaded.default), () => setFailed(true));
  }, []);
  if (failed) return <div class="pane"><p class="failure pad" role="alert">The terminal view could not be loaded. Check the connection and open the tab again.</p></div>;
  if (!Pane) return <div class="pane"><p class="connecting pad" role="status"><Spinner />Opening the terminal…</p></div>;
  return <Pane {...props} />;
}

/** The browser view, fetched the first time its tab is opened, like the terminal's. */
function LiveBrowser(props: { app: Controller; lane: LaneInfo; online: boolean; ask(words: string): void }) {
  const [Pane, setPane] = useState<typeof import("./browser").default>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    import("./browser").then((loaded) => setPane(() => loaded.default), () => setFailed(true));
  }, []);
  if (failed) return <div class="pane"><p class="failure pad" role="alert">The browser view could not be loaded. Check the connection and open the tab again.</p></div>;
  if (!Pane) return <div class="pane"><p class="connecting pad" role="status"><Spinner />Opening the browser…</p></div>;
  return <Pane {...props} />;
}

const SKELETON_MS = 1000;

/** Reserve a little space for history on slower opens and surface stalled reads independently
 * of the last known conversation. Neither state takes focus away from the draft. */
function Reading({ open, retry }: { open: Open; retry(): void }) {
  const [slow, setSlow] = useState(false);
  const state = open.readState;
  useEffect(() => {
    setSlow(false);
    if (state !== "opening") return;
    const timer = setTimeout(() => setSlow(true), SKELETON_MS);
    return () => clearTimeout(timer);
  }, [state]);
  if (state === "live") return null;
  if (state === "opening") return (
    <div class="reading">
      <p class="connecting" role="status"><Spinner />{open.view.conv.turns.length ? "Loading more messages…" : "Reading this lane…"}</p>
      {slow && !open.view.conv.turns.length && <div class="skeleton" aria-hidden="true"><i /><i /><i /></div>}
    </div>
  );
  const line = state === "unavailable" ? "This lane is unavailable" : state === "reconnecting" ? "Reconnecting to this lane…" : "Couldn’t load this lane";
  return <div class="read-error"><span role="status">{line}</span><button class="link" onClick={retry}>Try again</button></div>;
}

/** Keep the conversation and draft mounted across tab switches. */
export function LaneScreen({ state, app, stopped }: { state: State; app: Controller; stopped?: ComponentChildren }) {
  const open = state.open!;
  const [limit, setLimit] = useState(RECENT_TURNS);
  const info = state.projects?.find((p) => p.id === open.project)?.lanes.find((l) => l.id === open.lane);
  const turns = open.view.conv.turns;
  const cards = waiting(open);
  const [selected, show] = useState<Tab>(open.terminal ? "terminal" : "chat");
  const available = !!info && open.readState !== "unavailable";
  const tab = !available || (selected === "terminal" && !typed(info)) || (selected === "browser" && !info.browser) ? "chat" : selected;
  const visited = useRef(false);
  if (tab === "chat") visited.current = true;
  useEffect(() => { if (tab === "chat") app.startHistory?.(); }, [tab]);
  const shown = visited.current ? turns.slice(-limit) : [];
  const paging = open.view.paging;
  const earlier = () => {
    hold();
    if (!paging) setLimit(limit + RECENT_TURNS);
    if (paging || turns.length <= limit) app.earlier();
  };
  const { scroller, scrolled, behind, toBottom, hold, inspect } = useFollow(open.view, tab, limit, cards.length);
  const now = laneState(undefined, undefined, open);
  const terminal = !!info && typed(info);
  const watched = !!info && readOnly(info) && !terminal;
  const away = state.status.kind !== "online";
  const online = !away && open.readState === "live";
  const status = away ? state.status.kind === "stopped" ? "Offline" : "Reconnecting…" :
    open.readState === "opening" ? "Loading…" : open.readState === "reconnecting" ? "Reconnecting…" : online ? STATE_WORD[now] : "Unavailable";
  const project = state.projects?.find((p) => p.id === open.project);
  // Where this lane is: its project, and its own branch when it has one.
  const where = [info?.runs, project?.name, info?.wt].filter(Boolean).join(" · ");
  // Where the person has been in this lane, so Back steps through it: out of a diff, then to
  // the view they came from, and to the lanes only from the first one. It used to go straight
  // to the lanes from anywhere.
  const trail = useRef<Tab[]>([]);
  const inner = useRef<(() => boolean) | undefined>(undefined);
  const setTab = (next: Tab) => {
    if (next === tab) return;
    trail.current.push(tab);
    inner.current = undefined;
    show(next);
  };
  const back = (event: Event) => {
    // A view with a page of its own inside it (a diff) closes that first.
    event.preventDefault();
    if (inner.current?.()) return;
    const before = trail.current.pop();
    // Nowhere left to step back to in this lane: out to the lanes.
    if (before === undefined) return void (location.hash = "#home");
    inner.current = undefined;
    show(before);
  };
  const [changed, setChanged] = useState<number>();
  // Words another view put in the message field: an example request from the Browser tab.
  const [seed, setSeed] = useState<{ words: string; n: number }>();
  // A terminal lane has a terminal to look at; any lane has changes.
  const tabs: [Tab, string][] = [["chat", "Chat"]];
  if (available) {
    if (terminal) tabs.push(["terminal", "Terminal"]);
    if (info.browser) tabs.push(["browser", "Browser"]);
    tabs.push(["changes", changed ? `Changes ${changed}` : "Changes"]);
  }
  return (
    <main class="lane">
      <header class="bar glass">
        <div class="bar-row">
          <a class="back" href="#home" aria-label="Back" onClick={back}><Icon name="back" size={24} /></a>
          <Mark mark={info?.mark} />
          <div class="bar-title">
            <h1 tabIndex={-1}>{info?.title || "Lane"}</h1>
            <p>{state.status.kind === "reconnecting" ? <button class="link" onClick={app.retry}>Try now</button> : where}</p>
          </div>
          <div class="lane-status">
            <p class={`chip ${online ? now : "offline"}`} role="status"><span class="light" />{status}</p>
            {tab === "chat" && !watched && open.view.running && (
              <button class="attach halt" aria-label="Stop" disabled={!online || open.sending || (terminal && state.recovering?.has(open.scope))} onClick={() => void app.stop()}><Icon name="stop" size={21} /></button>
            )}
          </div>
        </div>
      </header>
      {stopped}
      {/* The other tabs' panes. Chat stays mounted beside them, hidden, so it keeps its place. */}
      {tab === "terminal" && info && <LiveTerminal app={app} lane={info} online={!away} view={() => setTab("chat")} />}
      {tab === "browser" && info && <LiveBrowser app={app} lane={info} online={!away && state.status.kind === "online"} ask={(words) => (setSeed({ words, n: Date.now() }), setTab("chat"))} />}
      {tab === "changes" && info && <Changes app={app} lane={info} counted={setChanged} onBack={(close) => (inner.current = close)} />}
      <div class="turns" ref={scroller} onScroll={scrolled} onClickCapture={inspect} hidden={tab !== "chat"}>
        {online && emptyChat(open) && <p class="dim pad">{watched ? "Nothing here yet. Start it on the computer." : "Nothing here yet. Send a message to start."}</p>}
        {(turns.length > limit || open.view.cut) && <button class="link" aria-live="polite"
          disabled={paging === "loading" || (!online && turns.length <= limit)} onClick={earlier}>
          {paging === "loading" ? "Loading earlier messages…" : paging ? "Retry" : open.view.details && turns.length <= limit ? "Load full details" : "Show earlier"}
        </button>}
        {shown.map((turn) => <TurnView key={turn.id} turn={turn} />)}
      </div>
      {tab === "chat" && !away && <Reading open={open} retry={app.retry} />}
      <div class="lane-foot" hidden={tab !== "chat"}>
        {behind && <button class="jump" onClick={toBottom}>New activity</button>}
        <Dock open={open} app={app} online={online} />
        {watched ? <Watching open={open} lane={info} app={app} /> : <Composer lane={info} key={JSON.stringify([open.scope, terminal, info?.wt, info?.agent])} open={open} app={app} online={online} chat={!terminal} seed={seed} check={() => setTab("terminal")} />}
      </div>
      <Tabs tabs={tabs} tab={tab} choose={setTab} />
    </main>
  );
}
