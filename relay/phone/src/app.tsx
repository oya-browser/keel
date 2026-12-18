// The phone app's entry (`mobile/`): the same screens as the browser page, a pairing that comes
// from the camera or the clipboard rather than the address bar, Wi-Fi and Tailscale through the
// app's native code (`native.ts`), and 4G through the relay the link named.
import { deferred } from "./deferred";
import { AppTile, Icon, Spinner } from "./icons";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { phoneStorage } from "./work";
import { SPEAKS } from "./connection";
import { start, type Controller } from "./controller";
import { load, parseLink, RELAYS, save, type Pairing } from "./link";
import { nativeFetch, pairWith } from "./native";
import type { Socket } from "./session";
import { App, deviceName, Replace } from "./shell";
import { addPluginListener, invoke } from "@tauri-apps/api/core";
import { useStore } from "./store";
import { useOnSale } from "./sale";

/** The address of the sample computer in `demo.ts`: a pairing that carries it reaches no network. */
const DEMO_ADDRESS = "demo";
const isDemo = (pairing: Pairing | undefined) => pairing?.address === DEMO_ADDRESS;

/** Start the controller for `pairing`, telling the app where the computer is first. */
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

// The signed app page includes this screen locally, off the launch path for paired phones.
const Unpaired = deferred("pairing", () => import("./unpaired").then((m) => m.Unpaired));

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

/** Keep the device registered while paired even if the person never opens Settings. */
function Notifications({ app }: { app: Controller }) {
  const paired = useStore(app.store, (s) => s.pair.kind === "paired" && s.status.kind === "online");
  const [now, setNow] = useState(() => phoneStorage()?.getItem(ASKED) ?? null);
  const keep = (value: string) => (phoneStorage()?.setItem(ASKED, value), setNow(value));
  const [failed, setFailed] = useState<string>();
  const [settingsFailed, setSettingsFailed] = useState(false);
  // Paired launches need the scanner plugin only if the person opens system settings.
  const openAppSettings = async () => {
    setSettingsFailed(false);
    try {
      const scanner = await import("@tauri-apps/plugin-barcode-scanner");
      await scanner.openAppSettings();
    } catch {
      setSettingsFailed(true);
    }
  };
  const [busy, setBusy] = useState(false);
  const attempt = useRef(0);
  const register = async () => {
    const id = ++attempt.current;
    setFailed(undefined);
    setBusy(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_, no) => {
        timer = setTimeout(() => no(new Error("Apple didn’t answer.")), APPLE_WAIT_MS);
      });
      const push = await Promise.race([invoke<{ platform: string; token: string; sandbox: boolean }>("plugin:oya|register"), late]);
      if (attempt.current !== id) return;
      if (!(await app.notifyAt(push))) throw new Error("Your computer didn’t take this phone’s address.");
    } catch (why) {
      if (attempt.current !== id) return;
      const said = why instanceof Error ? why.message : String(why);
      if (said === NATIVE_OFF) keep("denied");
      else setFailed(said);
    } finally {
      clearTimeout(timer);
      if (attempt.current === id) setBusy(false);
    }
  };
  const turnOn = () => {
    if (busy) return;
    keep("on");
    void register();
  };
  // Said again on every launch and every pairing: the computer keeps the address with the
  // pairing, so a phone paired again had notifications "on" and a computer with nowhere to
  // send them. Apple also changes the address over time.
  useEffect(() => {
    if (paired && now === "on") void register();
    return () => { attempt.current++; };
  }, [paired]);
  if (!paired) return <p class="denied">Reconnect to manage notifications.</p>;
  if (settingsFailed) return <p class="denied" role="alert">Couldn’t open Settings. Open Settings on your phone and choose Oya Factory. <button class="link" onClick={openAppSettings}>Try Again</button></p>;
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
  return <div class="group group-row">
    <span class="tile"><Icon name="bell" size={18} /></span>
    <p class="notice-text"><b>Notifications</b><span role="status">{busy ? "Setting up…" : "On"}</span></p>
    <button class="link" onClick={() => void openAppSettings()}>Manage</button>
  </div>;
}

/** On the demo's home screen: that these lanes are samples, and the way to the real thing. */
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

const PlanScreen = deferred("4G plan", () => import("./plan").then((m) => m.PlanScreen));

/** Offer purchases only where the native StoreKit integration reports availability. */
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
        void invoke<string | null>("debug_say").then(async (words) => {
          if (!words) return;
          const { say } = await import("./debug-say");
          underTest = true;
          say(words);
        }).catch(() => undefined);
      });
    }).catch(() => undefined);
  }
  const inDemo = isDemo(kept) || demoing;
  if (app) return <App app={app} demo={inDemo && <LeaveDemo />}
    extras={<>{!inDemo && <Notifications app={app} />}<PlanRow /></>}
    plan={(close) => <PlanScreen app={app} name={inDemo ? "your computer" : (kept?.name ?? "your computer")} demo={inDemo} close={close} />} />;
  return starting ? <Connecting /> : <Unpaired parseLink={parseLink} use={use} said={failed ? "failed" : "start"} />;
}

/** Set once a development build was launched with `--say`: only then is its link taken for a
 *  protected one, so a simulator on plain Wi-Fi can exercise what needs one. A release build
 *  has no `--say` and never sets it. */
let underTest = false;

openFromNotifications();
render(<AppRoot />, document.getElementById("app")!);
