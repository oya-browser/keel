// The phone app's entry (`mobile/`): the same screens as the browser page, a pairing that comes
// from the camera or the clipboard rather than the address bar, Wi-Fi and Tailscale through the
// app's native code (`native.ts`), and 4G through the relay the link named.
import { ThisPhone } from "./voice";
import { AppTile, Icon, Spinner } from "./icons";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { phoneStorage } from "./work";
import { SPEAKS } from "./connection";
import { start, type Controller } from "./controller";
import { load, parseLink, RELAYS, save, type Pairing } from "./link";
import { nativeFetch, pairWith } from "./native";
import type { Socket } from "./session";
import { App, deviceName, Replace } from "./shell";
import { addPluginListener, invoke } from "@tauri-apps/api/core";
import { useStore } from "./store";
import { PlanScreen, useOnSale } from "./plan";
import { checkPermissions, Format, openAppSettings, requestPermissions, scan } from "@tauri-apps/plugin-barcode-scanner";

/** Start the controller for `pairing`, telling the app where the computer is first. */
/** The address of the sample computer in `demo.ts`: a pairing that carries it reaches no network. */
const DEMO_ADDRESS = "demo";
const isDemo = (pairing: Pairing | undefined) => pairing?.address === DEMO_ADDRESS;

async function begin(pairing: Pairing): Promise<Controller> {
  // Loaded only when asked for: the sample lanes are not part of what every launch pays for.
  const demo = isDemo(pairing) ? (await import("./demo")).demoFetch : undefined;
  if (!demo && pairing.direct && pairing.address) await pairWith(pairing.address);
  const relay = pairing.relay ?? RELAYS[0];
  return start(pairing, {
    dial: (r) => new WebSocket(`wss://${relay}/d/${r}?${SPEAKS}`) as unknown as Socket,
    ask: demo ?? nativeFetch,
    storage: demo ? undefined : phoneStorage(),
    keep: (kept) => save(phoneStorage(), kept),
    deviceName: deviceName(),
    trusted: () => underTest,
  });
}

/** What the first screen says, by what just happened. */
const SAID = {
  start: { title: "Pair this phone with your computer", body: "", alert: false },
  notOurs: { title: "This isn’t an Oya Factory code.", body: "Scan the one under Pair a phone on your computer.", alert: true },
  notALink: { title: "The copied text isn’t a pairing link.", body: "On your computer, choose Pair a phone, then Copy link.", alert: true },
  failed: { title: "Couldn’t reach your computer.", body: "Check that this phone is on the same network, or scan a new code.", alert: true },
  noCamera: { title: "Camera access is off.", body: "Turn on Camera for Oya Factory in Settings, or choose Copy link on your computer and paste it here.", alert: true },
} as const;

/** The camera, asked for the first time if need be. False when the person said no. */
async function camera(): Promise<boolean> {
  const now = await checkPermissions();
  if (now === "granted") return true;
  return (await requestPermissions()) === "granted";
}

/** Nothing paired yet: the person scans the code on the computer, or pastes its link. */
function Unpaired({ use, said: first = "start" }: { use(pairing: Pairing): void; said?: keyof typeof SAID }) {
  const [said, setSaid] = useState<keyof typeof SAID>(first);
  const [scanning, setScanning] = useState(false);
  const scanCode = async () => {
    setScanning(true);
    try {
      if (!(await camera().catch(() => false))) return setSaid("noCamera");
      const scanned = await scan({ windowed: false, formats: [Format.QRCode] }).catch(() => undefined);
      if (!scanned) return;
      const pairing = parseLink(scanned.content);
      if (pairing) use(pairing);
      else setSaid("notOurs");
    } finally {
      setScanning(false);
    }
  };
  // A field to paste into, not a clipboard read: iOS asks before a page reads the clipboard,
  // and in the app's web view that read never answered. Pasting into a field needs no asking.
  const [pasting, setPasting] = useState(false);
  const typed = (text: string) => {
    if (!text.trim()) return;
    const pairing = parseLink(text);
    if (pairing) use(pairing);
    else setSaid("notALink");
  };
  const { title, body, alert } = SAID[said];
  return (
    <main class="pair">
      <AppTile />
      <div class="pair-body" role={alert ? "alert" : "status"}>
        <h1 tabIndex={-1}>{title}</h1>
        {body && <p class="dim">{body}</p>}
        {said === "start" && (
          <ol class="steps">
            <li><span class="badge"><Icon name="laptop" size={22} /></span><span><b>Open Oya Factory</b><span class="dim">On the computer your lanes run on.</span></span></li>
            <li><span class="badge"><Icon name="link" size={22} /></span><span><b>Choose Pair a phone</b><span class="dim">It shows a code for this phone.</span></span></li>
            <li><span class="badge"><Icon name="scan" size={22} /></span><span><b>Scan the code</b><span class="dim">Then confirm on the computer.</span></span></li>
          </ol>
        )}
      </div>
      <div class="pair-actions">
        {said === "noCamera" ? (
          <button class="wide primary" onClick={() => void openAppSettings()}>Open Settings</button>
        ) : (
          <button class="wide primary" disabled={scanning} onClick={() => void scanCode()}>{scanning ? "Opening Camera…" : <><Icon name="scan" size={20} />Scan Code</>}</button>
        )}
        {pasting ? (
          <>
            <input
              class="field"
              aria-label="Pairing link"
              placeholder="Paste the link here"
              autoFocus
              autoCapitalize="off"
              autoCorrect="off"
              spellcheck={false}
              onInput={(e) => typed((e.target as HTMLInputElement).value)}
            />
            <button class="link" onClick={() => setPasting(false)}>Cancel</button>
          </>
        ) : (
          <button class="link" onClick={() => setPasting(true)}>Paste a Link Instead</button>
        )}
        {/* The app before a computer is paired: sample lanes, so there is something to look at. */}
        {!pasting && <button class="link" onClick={() => void import("./demo").then(({ DEMO }) => use(DEMO))}>See a Demo</button>}
      </div>
    </main>
  );
}

/** Between a scan and the first screen: never blank, and never for good. */
function Connecting() {
  return (
    <main class="pair">
      <AppTile />
      <p class="pair-body connecting" role="status"><Spinner />Connecting to your computer…</p>
    </main>
  );
}

const ASKED = "oya-factory.notifications-asked";
/** How long Apple has to hand over this phone's address before the phone says it did not. */
const APPLE_WAIT_MS = 15000;
/** What the app says when the phone's own setting refuses notifications (OyaPlugin.swift). */
const NATIVE_OFF = "Notifications are off.";

/** Asked once on the home screen, as a line rather than a sheet: whether to be told when a lane
 *  needs you. "denied" is the phone's own setting saying no, which only Settings can change. */
function Notifications({ app }: { app: Controller }) {
  const paired = useStore(app.store, (s) => s.pair.kind === "paired" && s.status.kind === "online");
  const [now, setNow] = useState(() => phoneStorage()?.getItem(ASKED));
  const keep = (value: string) => (phoneStorage()?.setItem(ASKED, value), setNow(value));
  // Each step that can fail says so: the phone refusing, Apple not answering, and the computer
  // not taking the address were all the same silence, with the switch reading "on".
  const [failed, setFailed] = useState<string>();
  const register = async () => {
    setFailed(undefined);
    const late = new Promise<never>((_, no) => setTimeout(() => no(new Error("Apple didn’t answer.")), APPLE_WAIT_MS));
    const push = await Promise.race([invoke<{ platform: string; token: string; sandbox: boolean }>("plugin:oya|register"), late]);
    if (!(await app.notifyAt(push))) throw new Error("Your computer didn’t take this phone’s address.");
  };
  const refused = (why: unknown) => {
    const said = why instanceof Error ? why.message : String(why);
    if (said === NATIVE_OFF) keep("denied");
    else setFailed(said);
  };
  const turnOn = () => {
    keep("on");
    void register().catch(refused);
  };
  // Said again on every launch and every pairing: the computer keeps the address with the
  // pairing, so a phone paired again had notifications "on" and a computer with nowhere to
  // send them. Apple also changes the address over time.
  useEffect(() => {
    if (paired && now === "on") void register().catch(refused);
  }, [paired]);
  if (!paired) return null;
  if (failed && now === "on") return <p class="denied" role="alert">Notifications aren’t set up. {failed} <button class="link" onClick={turnOn}>Try Again</button></p>;
  if (now === null)
    return (
      <div class="notice">
        <span class="tile"><Icon name="bell" size={18} /></span>
        <p class="notice-text"><b>Notifications</b><span>Know when a lane needs you.</span></p>
        <button class="on" onClick={turnOn}>Turn On</button>
        <button class="x" aria-label="Dismiss" onClick={() => keep("off")}><Icon name="close" size={14} /></button>
      </div>
    );
  // Off is never for good: dismissed or refused, the way back stays one tap away.
  if (now === "denied")
    return <p class="denied">Notifications are off in Settings. <button class="link" onClick={() => void openAppSettings()}>Open Settings</button> <button class="link" onClick={turnOn}>Try Again</button></p>;
  if (now === "off") return <p class="denied">Notifications are off. <button class="link" onClick={turnOn}>Turn On</button></p>;
  return null;
}

/** On the demo's home screen: that these lanes are samples, and the way to the real thing. */
/** The computer this phone is paired with, as a Settings-style group: who it is, then what can
 *  be done to it — Reconnect, and Forget in red, which asks again because the phone cannot undo it. */
function Computer({ app }: { app: Controller }) {
  const name = useStore(app.store, (s) => s.name);
  const [sure, setSure] = useState(false);
  const forget = () => {
    if (!sure) return setSure(true);
    app.forget();
    location.hash = "";
    location.reload();
  };
  return (
    <section class="group" aria-label="Paired computer">
      <div class="group-row">
        <span class="tile"><Icon name="laptop" size={18} /></span>
        <p class="notice-text"><b>{name}</b><span>Paired computer</span></p>
      </div>
      <button class="group-row action" onClick={app.retry}>Reconnect</button>
      <button class="group-row action danger" onClick={forget}>{sure ? "Tap again to forget — you’ll pair again" : "Forget This Computer"}</button>
    </section>
  );
}

function LeaveDemo() {
  const leave = () => {
    save(phoneStorage(), undefined);
    location.hash = "";
    location.reload();
  };
  return (
    <div class="notice">
      <span class="tile"><Icon name="laptop" size={18} /></span>
      <p class="notice-text"><b>This is a demo</b><span>Sample lanes. Nothing here runs.</span></p>
      <button class="on" onClick={leave}>Pair a Computer</button>
    </div>
  );
}

/** A tapped notification opens its lane. The app keeps the tap until the page takes it, so a
 *  tap that launched the app — before this page was listening — opens the lane too; it used to
 *  open the home screen. Taken, never just heard: the event and the launch both arrive for one
 *  tap, and the lane must be opened once, not again the next time the app comes forward. */
function openFromNotifications() {
  const take = () =>
    void invoke<{ project?: string; lane?: string }>("plugin:oya|opened")
      .then(({ project, lane }) => {
        if (project && lane) location.hash = `#lane/${project}/${encodeURIComponent(lane)}`;
      })
      .catch(() => undefined);
  take();
  void addPluginListener("oya", "opened", take).catch(() => undefined);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && take());
}

let probed = false;
let opening = false;

/** The address's fragment, kept current: the plan screen is one, so Back leaves it. */
function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  return hash;
}

/** On Home, in the app: where the 4G plan is bought — one row that opens it. */
function PlanRow() {
  if (!useOnSale()) return null;
  return (
    <a class="group group-row" href="#plan">
      <span class="tile"><Icon name="globe" size={18} /></span>
      <p class="notice-text"><b>4G plan</b><span>Reach your computer from anywhere.</span></p>
      <Icon class="chevron" name="forward" size={16} />
    </a>
  );
}

function AppRoot() {
  const hash = useHash();
  const [kept] = useState(() => load(phoneStorage()));
  const [app, setApp] = useState<Controller>();
  const [instead, setInstead] = useState<Pairing>();
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [demoing, setDemoing] = useState(false);
  const go = (pairing: Pairing) => {
    setDemoing(isDemo(pairing));
    setStarting(true);
    setFailed(false);
    // A computer that cannot be reached goes back to the first screen and says so.
    void begin(pairing).then(setApp, () => (setStarting(false), setFailed(true)));
  };
  const use = (pairing: Pairing) => {
    if (kept?.confirmed && pairing.r !== kept.r && !(pairing.direct && kept.direct && pairing.address === kept.address)) return setInstead(pairing);
    go(pairing);
  };
  if (!app && !starting && !failed && kept) use(kept);
  // A development build may be handed a link at launch, and says what this webview offers.
  if (!app && !starting && !kept && !probed) {
    probed = true;
    void invoke("debug_log", { text: `secure=${isSecureContext} subtle=${!!globalThis.crypto?.subtle} origin=${location.origin}` }).catch(() => undefined);
    void invoke<string | null>("debug_link").then((link) => {
      // `--pair demo` opens the sample computer, for a simulator nobody can tap.
      if (link === DEMO_ADDRESS) return void import("./demo").then(({ DEMO }) => use(DEMO));
      const pairing = link ? parseLink(link) : undefined;
      if (pairing) use(pairing);
    }).catch(() => undefined);
  }
  if (instead && kept) return <Replace from={kept} to={instead} choose={(pairing) => (setInstead(undefined), go(pairing))} />;
  if (app && !opening) {
    opening = true;
    // A development build may be told a lane to open once the computer has listed it.
    void invoke<string | null>("debug_open").then((lane) => {
      if (!lane) return;
      const stop = app.store.subscribe(() => {
        const project = app.store.get().projects?.find((p) => p.lanes.some((l) => l.id === lane));
        if (!project) return;
        stop();
        location.hash = `#lane/${project.id}/${encodeURIComponent(lane)}`;
        void invoke<string | null>("debug_say").then((words) => words && ((underTest = true), say(words))).catch(() => undefined);
      });
    }).catch(() => undefined);
  }
  const inDemo = isDemo(kept) || demoing;
  if (app && hash === "#plan") return <PlanScreen app={app} name={inDemo ? "your computer" : (kept?.name ?? "your computer")} demo={inDemo} close={() => history.back()} />;
  if (app) return <App app={app} homeNotice={inDemo ? <><PlanRow /><LeaveDemo /></> : <><PlanRow /><Notifications app={app} /><ThisPhone /><Computer app={app} /></>} />;
  return starting ? <Connecting /> : <Unpaired use={use} said={failed ? "failed" : "start"} />;
}

/** Set once a development build was launched with `--say`: only then is its link taken for a
 *  protected one, so a simulator on plain Wi-Fi can exercise what needs one. A release build
 *  has no `--say` and never sets it. */
let underTest = false;

/** A development build's `--say`: types into the lane's own field and presses its own Send,
 *  once the lane has drawn them, so the path under test is the one a thumb takes. Words that
 *  begin `!pic ` first put a drawn picture through the lane's own file input, and `!tap` presses
 *  what a selector names. */
function say(words: string, tries = 40) {
  // Taps need no lane open, so a screen can be photographed with no keyboard ever raised.
  if (words.startsWith("!tap ")) return void steps(words.slice(5).split(" >> "));
  const field = document.querySelector<HTMLTextAreaElement>(".compose textarea");
  if (!field || field.disabled) return void (tries && setTimeout(() => say(words, tries - 1), 250));
  // `!tap <selector>` presses every element matching it instead: a row, Stop, a card's button.
  // `!tap <selector>` presses what it names instead; `a >> b` presses each in turn, waiting for
  // it to exist, and a last step of `type:words` types into the terminal's field and sends.
  const pictured = words.startsWith("!pic ");
  if (pictured) void picture();
  field.value = pictured ? words.slice(5) : words;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const press = (left = 60) => {
    const go = document.querySelector<HTMLButtonElement>(".compose .go.send");
    // With a picture, Send waits for its thumbnail: the upload has finished.
    if (go && !go.disabled && (!pictured || document.querySelector(".pictures canvas"))) return go.click();
    if (left) setTimeout(() => press(left - 1), 250);
  };
  setTimeout(press, 300);
}

/** A development build's chained presses; see `say`. */
function steps(left: string[], tries = 60) {
  const [step, ...rest] = left;
  if (!step) return;
  const again = () => void (tries && setTimeout(() => steps(left, tries - 1), 250));
  if (step.startsWith("type:")) {
    // Into the live terminal as a keyboard would: its own hidden field takes the text.
    const field = document.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
    if (!field) return again();
    field.focus();
    document.execCommand("insertText", false, step.slice(5));
    return void setTimeout(() => steps(rest), 600);
  }
  if (step.startsWith("at:")) {
    // A tap on the browser's picture, at a fraction of it: `at:0.5,0.2`.
    const shot = document.querySelector<HTMLCanvasElement>(".browser-shot canvas");
    const box = shot?.getBoundingClientRect();
    if (!shot || !box?.width || !document.querySelector(".browser-frame.zoomed")) return again();
    const [x, y] = step.slice(3).split(",").map(Number);
    shot.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + box.width * x, clientY: box.top + box.height * y }));
    return void setTimeout(() => steps(rest), 2500);
  }
  if (step.startsWith("page:")) {
    // Into the browser tab's own field, then its Send.
    const field = document.querySelector<HTMLInputElement>(".browser-foot .term-field");
    if (!field || field.disabled) return again();
    field.value = step.slice(5);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return void setTimeout(() => (document.querySelector<HTMLButtonElement>(".browser-foot .go.send")?.click(), setTimeout(() => steps(rest), 4000)), 400);
  }
  const found = [...document.querySelectorAll<HTMLElement>(step)].filter((el) => !(el as HTMLButtonElement).disabled);
  if (!found.length) return again();
  found.forEach((el) => el.click());
  setTimeout(() => steps(rest), 600);
}

/** A picture with words an agent can read back, given to the file input as a chosen photo is. */
async function picture() {
  const canvas = document.createElement("canvas");
  canvas.width = 2400;
  canvas.height = 1600;
  const pen = canvas.getContext("2d")!;
  pen.fillStyle = "#1c1c1e";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = "#cdee1f";
  pen.font = "bold 220px sans-serif";
  pen.fillText("PURPLE OTTER 47", 160, 860);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  const input = document.querySelector<HTMLInputElement>(".compose-row input[type=file]");
  if (!blob || !input) return;
  const chosen = new DataTransfer();
  chosen.items.add(new File([blob], "drawn.png", { type: "image/png" }));
  input.files = chosen.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

openFromNotifications();
render(<AppRoot />, document.getElementById("app")!);
