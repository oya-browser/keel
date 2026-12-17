// The Browser tab: the page the lane's agent has open, as a picture that follows it, and a way
// to take it over. While the person drives, a tap on the picture is a click on the page, what
// they type goes to the field they tapped, and the agent's own browser actions are refused
// until they hand it back. Loaded the first time the tab opens. The picture is drawn on a
// canvas: the page's content policy takes no image that is not one of its own files.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Controller, LaneInfo } from "./controller";
import { browserInput, type Field } from "./browser-input";
import { Icon, Spinner } from "./icons";

interface Frame { w: number; h: number; page_w: number; page_h: number; jpeg: string }
type Driving = "agent" | "you" | "other" | "idle";

/** The keys under the field, and the name the computer knows each by. */
const KEYS: [label: string, name: string, said: string][] = [
  ["Tab", "tab", "Tab"],
  ["Enter", "enter", "Enter"],
  ["⌫", "backspace", "Delete"],
  ["↑ page", "page-up", "Page up"],
  ["↓ page", "page-down", "Page down"],
];
/** How long the ring where a tap landed stays, in milliseconds. */
const RING_MS = 400;

/** Bytes from base64, as the computer sends a picture. */
function bytes(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const BAR: Record<Driving, string> = { agent: "Agent is driving", you: "You’re driving", other: "Another screen is driving", idle: "Control went back to the agent after 5 minutes idle." };

/** Requests that get the agent to open a page: offered when the lane has none, so the tab says
 *  how to use it and not only that it is empty. */
const EXAMPLES = ["Open github.com and show me my open pull requests", "Open the app on localhost and check the sign-in page", "Search the docs for how this API handles errors"];

/** `ask` puts a request in the lane's message field and shows the chat, for the person to send. */
export default function BrowserPane({ app, lane, online, ask }: { app: Controller; lane: LaneInfo; online: boolean; ask(words: string): void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stream = useRef<number | undefined>(undefined);
  const [state, setState] = useState<"opening" | "live" | "none" | "empty" | "closed">("opening");
  const [driving, setDriving] = useState<Driving>("agent");
  const [why, setWhy] = useState("");
  const [failed, setFailed] = useState("");
  const [paused, pause] = useState(false);
  const [canType, allowTyping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);
  const [field, display] = useState<Field>({ focus: "none", text: "", generation: 0 });
  const input = useMemo(() => browserInput(display), []);
  const { focus: focused, text } = field;
  const [ring, setRing] = useState<{ x: number; y: number }>();
  useEffect(() => {
    setState("opening");
    input.clear();
    stream.current = undefined;
    setDriving("agent");
    setFailed("");
    setBusy(false);
    allowTyping(false);
    if (paused) return;
    let frameId = 0;
    if (!online) return setState("closed");
    const reset = () => {
      frameId++;
      input.clear();
      stream.current = undefined;
      setDriving("agent");
    };
    const stop = app.watch(
      `/api/browser/watch?lane=${encodeURIComponent(lane.id)}`,
      (event) => {
        if (event.event === "state") {
          const said = JSON.parse(event.data) as { stream: number; driving: Driving; typing?: boolean };
          allowTyping(said.typing !== false);
          if (stream.current !== said.stream || said.driving !== "you" || said.typing === false) input.clear();
          stream.current = said.stream;
          setDriving(said.driving);
          return;
        }
        if (event.event === "unavailable") {
          const said = JSON.parse(event.data) as { reason: string; kind?: string };
          // The same watch can resume frames without repeating its driver state.
          // Forget the field immediately but retain the watch ID until disconnection.
          frameId++;
          input.clear();
          setWhy(said.reason);
          return setState(said.kind === "no-page" ? "empty" : "none");
        }
        if (event.event !== "frame") return;
        const id = ++frameId;
        const frame = JSON.parse(event.data) as Frame;
        // Drawn only once decoded, so the picture never blanks between two frames.
        void createImageBitmap(new Blob([bytes(frame.jpeg) as BlobPart], { type: "image/jpeg" })).then((picture) => {
          const el = canvas.current;
          if (frameId !== id || !el) return picture.close();
          if (el.width !== frame.w || el.height !== frame.h) Object.assign(el, { width: frame.w, height: frame.h });
          el.getContext("2d")?.drawImage(picture, 0, 0);
          picture.close();
          setState("live");
        }, () => undefined);
      },
      (reason) => {
        reset();
        setWhy(reason ?? "");
        setState("closed");
      },
    );
    return () => {
      frameId++;
      input.clear();
      stop();
    };
  }, [lane.id, again, online, paused]);
  const safe = app.protectedLink();
  const you = driving === "you" && safe && online;
  /** One thing done to the page; why it could not be, said above the field. */
  const send = async <T,>(path: string, body: Record<string, unknown>): Promise<T | undefined> => {
    const lease = stream.current;
    if (lease === undefined || paused) return;
    setFailed("");
    try {
      const result = await app.act<T>(path, { lane: lane.id, stream: lease, ...body });
      if (stream.current === lease) return result;
    } catch (reason) {
      if (stream.current !== lease) return;
      input.clear();
      setFailed("text" in body ? "Typing unconfirmed. Check the page before typing again." :
        reason instanceof Error ? reason.message : "Couldn’t control this page.");
      return undefined;
    }
  };
  const take = async () => {
    setBusy(true);
    await send("/api/browser/drive/take", {});
    setBusy(false);
  };
  const tap = async (event: MouseEvent) => {
    const el = canvas.current;
    if (!you || !el || busy) return;
    setBusy(true);
    const focus = input.clear();
    const box = el.getBoundingClientRect();
    const at = { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
    setRing(at);
    setTimeout(() => setRing(undefined), RING_MS);
    const done = await send<{ focused?: string }>("/api/browser/drive/input", { tap: [at.x, at.y] });
    if (canType) focus(done?.focused);
    setBusy(false);
  };
  // Keep typing and navigation ordered. A failed or stale field must never send the key.
  const press = async (key?: string) => {
    if (!you || busy || field !== input.field()) return;
    const moving = key === "tab" || key === "enter";
    setBusy(true);
    try {
      if (text && (!key || moving)) {
        if (!canType || focused === "none") return;
        const typed = await send<{ ok?: boolean }>("/api/browser/drive/input", { text });
        if (!typed?.ok || field !== input.field()) return input.clear();
        input.edit(field, "");
      }
      if (!key) return;
      const focus = input.clear();
      const done = await send<{ focused?: string }>("/api/browser/drive/input", { key });
      if (canType && key === "tab") focus(done?.focused);
    } finally { setBusy(false); }
  };
  const typing = (event: Event) => input.edit(field, (event.target as HTMLInputElement).value);
  const entered = (event: KeyboardEvent) => {
    if (event.isComposing || !["Enter", "Tab"].includes(event.key)) return;
    event.preventDefault();
    void press(event.key.toLowerCase());
  };
  const finish = () => {
    input.clear();
    if (you) void send("/api/browser/drive/release", {});
    stream.current = undefined;
    pause(true);
  };
  if (paused) return (
    <div class="pane browser-empty">
      <h2>Finish signing in on your computer.</h2>
      <p>Phone control and the page preview are paused. Complete the sign-in in the tab that opened, then come back here.</p>
      <button class="wide primary" onClick={() => pause(false)}>Resume browser</button>
    </div>
  );
  return (
    <div class="pane browser-pane">
      <div class="term-bar">
        <span class={`drive-word${you ? " you" : ""}`}>{state === "opening" ? "Opening the browser…" : state === "live" ? BAR[driving] : state === "empty" ? "No page open" : why || "The browser can’t be shown right now."}</span>
        {(state === "closed" || state === "none") && <button class="link" onClick={() => setAgain((n) => n + 1)}>Try again</button>}
        {(state === "live" || state === "none") && <button class="link" onClick={finish}>Use computer</button>}
        {state === "live" && you && <button class="link" onClick={() => { input.clear(); void send("/api/browser/drive/release", {}); }}>Hand back</button>}
      </div>
      <div class={`browser-frame${online ? "" : " dimmed"}${you ? " zoomed" : ""}`}>
        {state === "opening" && <p class="connecting pad" role="status"><Spinner />Opening the browser…</p>}
        {state === "empty" && (
          <div class="browser-empty">
            <span class="empty-mark"><Icon name="globe" size={28} /></span>
            <h2>No page open yet</h2>
            <p>The agent opens a page when its work needs a website. Once one is open you can watch it here, and take control to sign in or click something yourself.</p>
            <p class="eg">Ask it to open one. For example:</p>
            <ul>
              {EXAMPLES.map((words) => <li key={words}><button onClick={() => ask(words)}>{words}<Icon name="forward" size={14} /></button></li>)}
            </ul>
            <p class="dim small">Tapping an example puts it in the message field for you to send.</p>
          </div>
        )}
        <div class="browser-shot" hidden={state !== "live"}>
          <canvas ref={canvas} aria-label="The page open in this lane" role="img" onClick={(e) => void tap(e)} />
          {ring && <span class="tap-ring" style={{ left: `${ring.x * 100}%`, top: `${ring.y * 100}%` }} />}
        </div>
      </div>
      {state === "live" && (
        <footer class="composer browser-foot">
          {failed && <p class="failure" role="alert">{failed}</p>}
          {safe && !canType && <p class="note">This browser supports taps and keys. Finish signing in on your computer.</p>}
          {safe && canType && <p class="note sign-in-help">Sign-in blocked or in another tab? Choose Use computer.</p>}
          {!you && safe && <button class="wide primary" disabled={!online || busy} onClick={() => void take()}>{busy ? <Spinner size={18} /> : "Take control"}</button>}
          {!you && !safe && <p class="note">Take control needs 4G or Tailscale. On this Wi-Fi link a password would travel unprotected.</p>}
          {you && (
            <>
              <div class="keybar" role="toolbar" aria-label="Page keys">
                {KEYS.map(([label, name, said]) => <button key={name} class="key" aria-label={said} disabled={!online || busy || (!!text && name !== "tab" && name !== "enter")} onClick={() => void press(name)}>{label}</button>)}
              </div>
              {canType && <div class="compose">
                {/* Two fields rather than one whose type changes: what was typed into a password
                    field is never shown by the other. */}
                {focused === "password" ? (
                  <input key={field.generation} class="term-field" autocomplete="off" type="password" aria-label="Type the password" placeholder="Type the password" value={text} disabled={!online || busy} autocapitalize="off" autocorrect="off" spellcheck={false} onInput={typing} onKeyDown={entered} />
                ) : (
                  <input key={field.generation} class="term-field" autocomplete="off" type="text" aria-label="Type into the page" placeholder={focused === "none" ? "Tap a field first" : "Type into the page"} value={text} disabled={!online || busy || focused === "none"} autocapitalize="off" autocorrect="off" spellcheck={false} onInput={typing} onKeyDown={entered} />
                )}
                <button class="key type-page" aria-label="Type it into the page" disabled={!online || busy || !text || focused === "none"} onClick={() => void press()}>{busy ? <Spinner size={18} /> : "Type"}</button>
              </div>}
            </>
          )}
        </footer>
      )}
    </div>
  );
}
