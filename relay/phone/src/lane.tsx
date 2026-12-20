// The third screen: one lane's turns, the cards holding it, and the composer: a terminal lane's
// types into the computer's terminal; a lane running outside Oya Factory says to type there.
import type { ComponentChildren } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { useFollow } from "./chat-follow";
import { Composer } from "./composer";
import { chatLoader } from "./chat-loader";
import { deferred } from "./deferred";
import { emptyChat, laneState, readOnly, typed, waiting, type Controller, type LaneInfo, type Open, type State } from "./controller";
import { STATE_WORD } from "./home";
import { Icon, Mark, Spinner, type IconName } from "./icons";
import { Speaking } from "./voice";
import { Waiting } from "./waiting";
import { RECENT_TURNS } from "./lane-read";

const Changes = deferred("Changes", () => import("./changes").then((m) => m.Changes));
const views = chatLoader("chat-views", () => import("./chat-views"));
const Card = deferred("request", () => views().then((m) => m.Card));
const TurnList = deferred("conversation", () => views().then((m) => m.TurnList));

/** Match desktop’s first-use state while keeping terminal and outside sessions explicit. */
function Welcome({ lane }: { lane?: LaneInfo }) {
  if (lane && readOnly(lane)) return <p class="dim pad">{typed(lane) ? "Send a message to the terminal." : "Nothing here yet. Start it on the computer."}</p>;
  return <div class="chat-empty">
    <Icon name="chat" size={28} />
    <h2>What are we building?</h2>
    <p>Work with {lane?.runs || "your agent"} in this lane. Ask a question, attach context, or start a task.</p>
    <span>@ for files · / for commands</span>
  </div>;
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
  if (!first) return null;
  return (
    <fieldset class="dock" disabled={!online}>
      <Card key={first.id} card={first} answer={app.answer} send={async (text) =>
        app.store.get().open?.scope === open.scope && app.send(text)} />
      {cards.length > 1 && <p class="more">{cards.length - 1} more waiting</p>}
    </fieldset>
  );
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
    follow.hold();
    if (!paging) setLimit(limit + RECENT_TURNS);
    if (paging || turns.length <= limit) app.earlier();
  };
  const follow = useFollow(open.view, tab === "chat", limit, cards.length);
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
  const setTab = useCallback((next: Tab) => {
    if (next === tab) return;
    trail.current.push(tab);
    inner.current = undefined;
    show(next);
  }, [tab]);
  const seeChanges = useCallback(() => setTab("changes"), [setTab]);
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
  // The mounted composer owns the draft. Nothing is replayed when its destination changes.
  const insert = useRef<((words: string) => void) | null>(null);
  const draft = useCallback((words: string) => insert.current?.(words), []);
  const writable = available && !readOnly(info);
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
          <Speaking turns={available && open.readState !== "opening" ? turns : []} title={info?.title || "Lane"}>
            {state.status.kind === "reconnecting" ? <button class="link" onClick={app.retry}>Try now</button> : where}
          </Speaking>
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
      {tab === "browser" && info && <LiveBrowser app={app} lane={info} online={!away && state.status.kind === "online"} ask={(words) => (draft(words), setTab("chat"))} />}
      {tab === "changes" && info && <Changes app={app} lane={info} counted={setChanged} onBack={(close) => (inner.current = close)} />}
      <div class="turns" aria-label="Conversation" role="region" ref={follow.scroller} onScroll={follow.scrolled}
        onWheel={follow.wheel} onClickCapture={follow.inspect} hidden={tab !== "chat"}>
        <div class="conversation" ref={follow.content}>
        {online && emptyChat(open) && <Welcome lane={info} />}
        {(turns.length > limit || open.view.cut) && <button class="link" aria-live="polite"
          disabled={paging === "loading" || (!online && turns.length <= limit)} onClick={earlier}>
          {paging === "loading" ? "Loading earlier messages…" : paging ? "Retry" : open.view.details && turns.length <= limit ? "Load full details" : "Show earlier"}
        </button>}
        {shown.length > 0 && <TurnList key={open.scope} turns={shown} agent={info?.runs}
          changes={available ? seeChanges : undefined} draft={writable && !open.sending ? draft : undefined} />}
        </div>
      </div>
      {tab === "chat" && !away && <Reading open={open} retry={app.retry} />}
      <div class="lane-foot" hidden={tab !== "chat"}>
        {follow.behind && <button class="jump" onClick={follow.toBottom}>Jump to latest <Icon name="up" size={16} /></button>}
        <Dock open={open} app={app} online={online} />
        {watched ? <Watching open={open} lane={info} app={app} /> : <Composer lane={info} key={JSON.stringify([open.scope, terminal, info?.wt, info?.agent])} open={open} app={app} online={online} chat={!terminal} insert={insert} writable={writable} check={() => setTab("terminal")} />}
      </div>
      <Tabs tabs={tabs} tab={tab} choose={setTab} />
    </main>
  );
}
