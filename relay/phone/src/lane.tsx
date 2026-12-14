// The third screen: one lane's turns, the cards holding it, and the composer: a terminal lane's
// types into the computer's terminal; a lane running outside Oya Factory says to type there.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Card } from "./cards";
import { shrink } from "./attach";
import { Changes } from "./changes";
import { laneState, readOnly, typed, waiting, type Attached, type Controller, type LaneInfo, type Open, type State } from "./controller";
import { STATE_WORD } from "./home";
import { Icon, Mark, Spinner, type IconName } from "./icons";
import { TurnView } from "./turn";
import { MicButton, MicNote, Speaking, useMic } from "./voice";
import { hush, unlock } from "./speak";

/** Turns drawn at first; the rest are behind "Show earlier". */
const RECENT_TURNS = 30;
/** How close to the bottom still counts as being at the bottom, in pixels. */
const NEAR_BOTTOM = 80;
const DRAFT = "oya-factory.draft.";
/** What a developer says to an agent most often, offered above an empty field. */
const PROMPTS = ["Continue", "Run the checks", "Summarise what changed", "Commit this"];
/** A thumbnail's side in device pixels: 64pt at 3x. */
const THUMB_PX = 192;

const readDraft = (lane: string) => {
  try {
    return localStorage.getItem(DRAFT + lane) ?? "";
  } catch {
    return "";
  }
};
const writeDraft = (lane: string, text: string) => {
  try {
    if (text) localStorage.setItem(DRAFT + lane, text);
    else localStorage.removeItem(DRAFT + lane);
  } catch {
    // Storage is off; the draft lasts as long as the page.
  }
};

/** What the empty field says, by the lane's state and the connection's. It names no agent:
 *  whether words can join a running turn is the computer's to say, and it says so if not. */
function placeholder(state: ReturnType<typeof laneState>, online: boolean): string {
  if (!online) return "Reconnecting…";
  return state === "needs" ? "Answer the card above" : "Message";
}

/** The round button: Send when there is something to send, and Stop while a turn runs and there
 *  is not. With words and a turn running, Send queues them for when it ends. */
function Go({ ready, running, open, online, send, stop }: { ready: boolean; running: boolean; open: Open; online: boolean; send(): void; stop(): void }) {
  if (open.sending) return <button class="go send" disabled aria-label="Sending"><Spinner size={18} /></button>;
  if (running && !ready) return <button class="go stop" aria-label="Stop" disabled={!online} onClick={stop}><Icon name="stop" size={18} /></button>;
  return <button class="go send" aria-label={running ? "Send when this turn ends" : "Send"} disabled={!online || !ready} onClick={send}><Icon name="up" size={18} /></button>;
}

/** The messages waiting for the running turn to end, each removable until it goes. */
function Waiting({ open, app }: { open: Open; app: Controller }) {
  if (!open.queued.length) return null;
  return (
    <ul class="queued" aria-label="Queued messages">
      {open.queued.map((message, i) => (
        <li key={message.id}>
          <span class="queued-text"><b>{message.handed ? "Sent" : i === 0 ? "Next" : "Then"}</b>{message.text || (message.attachments.length === 1 ? "Picture" : "Pictures")}</span>
          {!message.handed && <button aria-label="Remove from the queue" onClick={() => app.unqueue(message.id)}><Icon name="close" size={12} /></button>}
        </li>
      ))}
    </ul>
  );
}

/** A picture waiting to go with the next message: what the computer holds, and a preview of it. */
type Picture = Attached & { bytes: Uint8Array };

/** A picture's thumbnail, drawn on a canvas: the page's content policy takes no image that is
 *  not one of its own files, and a `blob:` preview is exactly that. */
function Thumb({ bytes }: { bytes: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    void createImageBitmap(new Blob([bytes as BlobPart])).then((picture) => {
      const el = canvas.current;
      if (!el) return;
      // Cover the square, as `object-fit: cover` would.
      const side = Math.min(picture.width, picture.height);
      el.getContext("2d")?.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, el.width, el.height);
    }, () => undefined);
  }, [bytes]);
  return <canvas ref={canvas} width={THUMB_PX} height={THUMB_PX} aria-hidden="true" />;
}

/** The pictures chosen for the next message, each removable before it is sent. */
function Pictures({ pictures, adding, remove }: { pictures: Picture[]; adding: boolean; remove(path: string): void }) {
  if (!pictures.length && !adding) return null;
  return (
    <ul class="pictures" aria-label="Attached pictures">
      {pictures.map((picture) => (
        <li key={picture.path}>
          <Thumb bytes={picture.bytes} />
          <button aria-label="Remove picture" onClick={() => remove(picture.path)}><Icon name="close" size={12} /></button>
        </li>
      ))}
      {adding && <li class="adding" role="status" aria-label="Attaching picture"><Spinner size={18} /></li>}
    </ul>
  );
}

/** The field, its pictures and its button. In a terminal lane the words are typed into the
 *  computer's terminal, and Stop is the key a person would press there. */
function Composer({ open, app, online, seed }: { open: Open; app: Controller; online: boolean; seed?: { words: string; n: number } }) {
  const [text, setText] = useState(() => readDraft(open.lane));
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [adding, setAdding] = useState(false);
  const [refused, setRefused] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const write = (next: string) => {
    setText(next);
    writeDraft(open.lane, next);
  };
  const mic = useMic(() => readDraft(open.lane), write);
  // Words offered from elsewhere in the lane land in the field, to be read and sent by hand.
  useEffect(() => {
    if (!seed) return;
    write(seed.words);
    box.current?.focus();
  }, [seed?.n]);
  const send = async () => {
    mic.abort();
    hush();
    unlock();
    // Kept until the computer has it: a failed send leaves the words and pictures where they were.
    if (!(await app.send(text, pictures.map(({ path, name, mime }) => ({ path, name, mime }))))) return box.current?.focus();
    setPictures([]);
    write("");
    box.current?.focus();
  };
  const add = async (file: File | undefined) => {
    if (!file) return;
    setAdding(true);
    setRefused("");
    try {
      const bytes = await shrink(file);
      const kept = await app.attach(bytes, "photo.jpg");
      if (kept) setPictures((now) => [...now, { ...kept, bytes }]);
    } catch {
      setRefused("That file could not be read as a picture.");
    } finally {
      setAdding(false);
    }
  };
  const ready = !adding && (!!text.trim() || pictures.length > 0);
  return (
    <footer class="composer">
      {open.failed && <p class="failure" role="alert">{open.failed}</p>}
      {refused && <p class="failure" role="alert">{refused}</p>}
      {open.view.error && !open.view.running && <p class="failure" role="alert">{open.view.error}</p>}
      <p class="sr" role="status">{open.sending ? "Sending…" : ""}</p>
      <Speaking />
      <MicNote mic={mic} />
      <Waiting open={open} app={app} />
      {/* With nothing typed and nothing running: the things said most often, one tap from the
          field. They fill it; the person reads and sends. */}
      {!text && !pictures.length && !open.view.running && !waiting(open).length && (
        <div class="prompts" role="group" aria-label="Saved prompts">
          {PROMPTS.map((words) => <button key={words} disabled={!online} onClick={() => (write(words), box.current?.focus())}>{words}</button>)}
        </div>
      )}
      <Pictures pictures={pictures} adding={adding} remove={(path) => setPictures((now) => now.filter((p) => p.path !== path))} />
      <div class="compose-row">
        <button class="attach" aria-label="Attach a picture" disabled={!online || adding || open.sending} onClick={() => picker.current?.click()}><Icon name="photo" size={22} /></button>
        <MicButton mic={mic} disabled={!online || open.sending} />
        <input ref={picker} class="sr" type="file" accept="image/*" tabIndex={-1} aria-hidden="true" onChange={(e) => { const input = e.target as HTMLInputElement; void add(input.files?.[0]); input.value = ""; }} />
        <div class="compose">
          <textarea
            ref={box}
            aria-label="Message"
            placeholder={mic.listening ? "Listening…" : placeholder(laneState(undefined, undefined, open), online)}
            rows={1}
            value={text}
            disabled={!online || open.sending}
            onInput={(e) => { if (mic.listening && (e as InputEvent).isTrusted) mic.abort(); write((e.target as HTMLTextAreaElement).value); }}
          />
          <Go ready={ready} running={open.view.running} open={open} online={online} send={() => void send()} stop={() => void app.stop()} />
        </div>
      </div>
    </footer>
  );
}

/** In place of the composer on a lane running outside Oya Factory: only the computer types. */
function Watching({ open, lane }: { open: Open; lane: LaneInfo }) {
  const where = lane.interface === "terminal" ? "Terminal lane" : "Outside Oya Factory";
  return (
    <footer class="composer">
      {open.failed && <p class="failure" role="alert">{open.failed}</p>}
      <p class="watching"><Icon name={lane.interface === "terminal" ? "terminal" : "laptop"} size={16} />{open.asking ? "Waiting for your answer on the computer" : `${where} · type on the computer`}</p>
    </footer>
  );
}

/** The first card waiting, docked above the composer so its buttons are never under it. */
function Dock({ open, app }: { open: Open; app: Controller }) {
  const cards = waiting(open);
  const first = cards[0];
  useEffect(() => {
    // A new card says so to a screen reader, but never takes the keyboard from someone typing.
    if (!first || document.activeElement instanceof HTMLTextAreaElement) return;
    document.getElementById(`card-${first.id}`)?.focus({ preventScroll: true });
  }, [first?.id]);
  if (!first) return null;
  return (
    <div class="dock">
      <Card key={first.id} card={first} answer={app.answer} send={(text) => app.send(text)} />
      {cards.length > 1 && <p class="more">{cards.length - 1} more waiting</p>}
    </div>
  );
}

/** Follows the bottom only while the person is at the bottom, including when the dock, a
 *  "Show all" or the growing field makes the turns shorter without a scroll. */
function useFollow(deps: unknown[]) {
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [behind, setBehind] = useState(false);
  const pin = () => scroller.current && (scroller.current.scrollTop = scroller.current.scrollHeight);
  // How far from the end the person was when they asked for earlier turns: kept, so what they
  // were reading stays under their thumb while older turns arrive above it.
  const held = useRef<number | undefined>(undefined);
  const hold = () => scroller.current && (held.current = scroller.current.scrollHeight - scroller.current.scrollTop);
  // Before paint, so a lane opens at its end rather than being seen scrolling there.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && held.current !== undefined) {
      el.scrollTop = el.scrollHeight - held.current;
      // Let go once the older turns have arrived (the list grew past where it was held).
      if (el.scrollHeight - held.current > 1) held.current = undefined;
    } else if (atBottom.current) pin();
    else setBehind(true);
  }, deps);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sized = new ResizeObserver(() => atBottom.current && pin());
    sized.observe(el);
    return () => sized.disconnect();
  }, []);
  const scrolled = () => {
    const el = scroller.current!;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    if (atBottom.current) setBehind(false);
  };
  const toBottom = () => {
    atBottom.current = true;
    setBehind(false);
    pin();
  };
  return { scroller, scrolled, behind, toBottom, hold };
}

type Tab = "chat" | "terminal" | "browser" | "changes";

const TAB_ICON: Record<Tab, IconName> = { chat: "chat", terminal: "terminal", browser: "globe", changes: "diff" };

/** The lane's views, as a switch at the bottom of the screen where a thumb is: arrow keys move
 *  between them, as on a tab list. */
function Tabs({ tabs, tab, choose }: { tabs: [Tab, string][]; tab: Tab; choose(tab: Tab): void }) {
  const move = (by: number) => choose(tabs[(tabs.findIndex(([id]) => id === tab) + by + tabs.length) % tabs.length][0]);
  return (
    <nav class="lane-tabs glass" role="tablist" aria-label="Lane views" onKeyDown={(e) => (e.key === "ArrowRight" ? move(1) : e.key === "ArrowLeft" ? move(-1) : undefined)}>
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
function LiveTerminal(props: { app: Controller; lane: LaneInfo; online: boolean }) {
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

export function LaneScreen({ state, app, stopped }: { state: State; app: Controller; stopped?: ComponentChildren }) {
  const open = state.open!;
  const [earlier, setEarlier] = useState(false);
  const info = state.projects?.find((p) => p.id === open.project)?.lanes.find((l) => l.id === open.lane);
  const turns = open.view.conv.turns;
  const shown = earlier ? turns : turns.slice(-RECENT_TURNS);
  const cards = waiting(open);
  const { scroller, scrolled, behind, toBottom, hold } = useFollow([open.view, cards.length, earlier]);
  const now = laneState(undefined, undefined, open);
  const terminal = !!info && typed(info);
  const watched = !!info && readOnly(info) && !terminal;
  const away = state.status.kind === "reconnecting";
  const project = state.projects?.find((p) => p.id === open.project);
  // Where this lane is: its project, and its own branch when it has one.
  const where = [info?.runs, project?.name, info?.wt].filter(Boolean).join(" · ");
  const [tab, show] = useState<Tab>("chat");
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
  const tabs: [Tab, string][] = [["chat", "Chat"], ...(terminal ? ([["terminal", "Terminal"]] as [Tab, string][]) : []), ...(info?.browser ? ([["browser", "Browser"]] as [Tab, string][]) : []), ["changes", changed ? `Changes ${changed}` : "Changes"]];
  return (
    <main class="lane">
      <header class="bar glass">
        <div class="bar-row">
          <a class="back" href="#home" aria-label="Back" onClick={back}><Icon name="back" size={24} /></a>
          <Mark mark={info?.mark} />
          <div class="bar-title">
            <h1 tabIndex={-1}>{info?.title || "Lane"}</h1>
            <p>{away ? <button class="link" onClick={app.retry}>Try now</button> : where}</p>
          </div>
          <p class={`chip ${away ? "needs" : now}`} role="status"><span class="light" />{away ? "Reconnecting…" : STATE_WORD[now]}</p>
        </div>
      </header>
      {stopped}
      {/* The other tabs' panes. Chat stays mounted beside them, hidden, so it keeps its place. */}
      {tab === "terminal" && info && <LiveTerminal app={app} lane={info} online={!away && state.status.kind === "online"} />}
      {tab === "browser" && info && <LiveBrowser app={app} lane={info} online={!away && state.status.kind === "online"} ask={(words) => (setSeed({ words, n: Date.now() }), setTab("chat"))} />}
      {tab === "changes" && info && <Changes app={app} lane={info} counted={setChanged} onBack={(close) => (inner.current = close)} />}
      <div class="turns" ref={scroller} onScroll={scrolled} hidden={tab !== "chat"}>
        {!open.view.loaded && <p class="connecting pad" role="status"><Spinner />Reading this lane…</p>}
        {open.view.loaded && turns.length === 0 && <p class="dim pad">{watched ? "Nothing here yet. Start it on the computer." : "Nothing here yet. Send a message to start."}</p>}
        {open.view.loaded && !earlier && turns.length > RECENT_TURNS && <button class="link" onClick={() => (hold(), setEarlier(true))}>Show earlier</button>}
        {/* Everything read is drawn and the lane began before it: read further back. */}
        {open.view.loaded && open.view.cut && (earlier || turns.length <= RECENT_TURNS) && <button class="link" onClick={() => (hold(), setEarlier(true), app.earlier())}>Show earlier</button>}
        {/* Drawn once caught up: a replay arrives in batches, and drawing each one is a scroll. */}
        {open.view.loaded && shown.map((turn) => <TurnView key={turn.id} turn={turn} />)}
      </div>
      <div class="lane-foot" hidden={tab !== "chat"}>
        {behind && <button class="jump" onClick={toBottom}>New activity</button>}
        <Dock open={open} app={app} />
        {watched ? <Watching open={open} lane={info} /> : <Composer key={open.lane} open={open} app={app} online={state.status.kind === "online"} seed={seed} />}
      </div>
      <Tabs tabs={tabs} tab={tab} choose={setTab} />
    </main>
  );
}
