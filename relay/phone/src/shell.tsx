// What the browser page and the phone app share above the controller: the screens, the banner,
// routing by the address's fragment, and the question asked before a link replaces a pairing.
// Each entry (`main.tsx` for the browser, `app.tsx` for the app) says only how it reaches the
// computer and where a pairing comes from.
import { ThisPhone } from "./voice";
import { AppTile } from "./icons";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { HOME_POLL_MS, type Controller, type State } from "./controller";
import { HomeScreen } from "./home";
import { LaneScreen } from "./lane";
import { looksLikeLink, type Pairing, type Start } from "./link";
import { PairScreen } from "./pair";
import { useStore } from "./store";
import { STILL_TRYING, STILL_TRYING_MS, STOPPED } from "./words";

const LANE = /^#lane\/([^/]+)\/(.+)$/;

/** What the phone calls itself in Settings › Devices on the computer. */
export function deviceName(): string {
  const agent = navigator.userAgent;
  return /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android phone" : "Phone";
}

function route(app: Controller) {
  const lane = LANE.exec(location.hash);
  const open = app.store.get().open;
  let id: string | undefined;
  try {
    id = lane ? decodeURIComponent(lane[2]) : undefined;
  } catch {
    // Not an address this page wrote.
  }
  if (!lane || !id) return app.leave();
  const project = lane[1];
  if (open?.project !== project || open.lane !== id) app.open(project, id);
}

/** True once `since` is `STILL_TRYING_MS` old, and from then on. */
function useLate(since: number | undefined): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (since === undefined) return;
    const left = since + STILL_TRYING_MS - Date.now();
    if (left <= 0) return setLate(true);
    const timer = setTimeout(() => setLate(true), left);
    return () => clearTimeout(timer);
  }, [since]);
  return late;
}

/** Leave this pairing for the pairing screen: what a Wi-Fi pairing away from home needs. */
function pairAgain(app: Controller) {
  app.forget();
  location.hash = "";
  location.reload();
}

/** A connection that ended, or has been trying for a while, and needs the person: said in the
 *  page, under its title. A short reconnect is said where the screen already names the
 *  connection (home's eyebrow, a lane's status), not by a card. */
function Banner({ state, app }: { state: State; app: Controller }) {
  const { status, name, reach = "relay" } = state;
  const late = useLate(status.kind === "reconnecting" ? status.since : undefined);
  if (status.kind === "reconnecting" && late) {
    const notice = STILL_TRYING[reach](name);
    return (
      <div class="notice stopped" role="status">
        <span class="notice-text"><b>{notice.title}</b><span>{notice.body}</span></span>
        {reach === "wifi" ? <button class="on" onClick={() => pairAgain(app)}>Pair Again</button> : <button class="on" onClick={app.retry}>Try Now</button>}
      </div>
    );
  }
  if (status.kind !== "stopped") return null;
  const notice = STOPPED[status.why](name);
  return (
    <div class="notice stopped" role="alert">
      <span class="notice-text"><b>{notice.title}</b><span>{notice.body}</span></span>
      <button class="on" onClick={app.retry}>Try again</button>
    </div>
  );
}

/** `homeNotice` is what only one entry has to say on the home screen (the app's notifications
 *  line). It comes in as a prop so this file, which the browser page builds too, imports
 *  nothing native. */
export function App({ app, homeNotice }: { app: Controller; homeNotice?: ComponentChildren }) {
  const state = useStore(app.store, (s) => s);
  const paired = state.pair.kind === "paired";
  useEffect(() => {
    if (!paired) return;
    route(app);
    // A pairing link opened in this same tab changes only the fragment: start over, so it is
    // handled (and taken out of the address) the way a fresh load handles it.
    const routed = () => (looksLikeLink(location.hash) ? location.reload() : route(app));
    // A phone drops its sockets in the background; coming back is when to dial again.
    const woke = () => document.visibilityState === "visible" && (app.retry(), void app.refresh());
    const poll = setInterval(() => document.visibilityState === "visible" && void app.refresh(), HOME_POLL_MS);
    addEventListener("hashchange", routed);
    addEventListener("online", woke);
    document.addEventListener("visibilitychange", woke);
    return () => {
      clearInterval(poll);
      removeEventListener("hashchange", routed);
      removeEventListener("online", woke);
      document.removeEventListener("visibilitychange", woke);
    };
  }, [paired]);
  // The page is kept as tall as what the keyboard leaves visible. Left at the screen's height,
  // the keyboard covered the bottom of it (the field, the terminal's last rows) and the phone
  // panned the whole page up to show the caret, taking the header with it.
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const fit = () => {
      document.documentElement.style.setProperty("--tall", `${Math.round(view.height)}px`);
      // With the keyboard up, what sits under the field (the lane's switch) gives its room up.
      document.documentElement.classList.toggle("kb", window.innerHeight - view.height > KEYBOARD_PX);
      window.scrollTo(0, 0);
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
    };
  }, []);
  // After a screen changes, focus goes to its heading so a screen reader says where it is.
  useEffect(() => document.querySelector<HTMLElement>("h1")?.focus(), [paired, state.open?.lane]);
  if (!paired) return <PairScreen state={state} app={app} />;
  return (
    state.open ? <LaneScreen state={state} app={app} stopped={<Banner state={state} app={app} />} /> : <HomeScreen state={state} top={<Banner state={state} app={app} />} notice={homeNotice} retry={app.retry} />
  );
}


/** The least a keyboard takes of the screen's height, in CSS pixels. */
const KEYBOARD_PX = 120;

/** Asked before a link for another computer replaces the one this phone is paired with. */
export function Replace({ from, to, choose }: { from: Pairing; to: Pairing; choose(pairing: Pairing): void }) {
  return (
    <main class="pair">
      <AppTile />
      <div class="pair-body">
        <h1 tabIndex={-1}>This phone is already paired with {from.name}.</h1>
        <p class="dim">This link pairs it with a different computer{to.name === from.name ? " that uses the same name" : `, called ${to.name}`}. Only do that if you just scanned the code on a computer of yours.</p>
      </div>
      <div class="pair-actions">
        <button class="wide primary" onClick={() => choose(from)}>Keep {from.name}</button>
        <button class="wide" onClick={() => choose(to)}>Pair with the other computer</button>
      </div>
    </main>
  );
}

/** Start the controller for `first`, or ask first when a link would replace a pairing. */
export function Root({ first, begin }: { first: Start; begin(pairing: Start["pairing"]): Controller }) {
  const [asking, setAsking] = useState(first.instead);
  const [app, setApp] = useState<Controller | undefined>(() => (first.instead ? undefined : begin(first.pairing)));
  if (asking) return <Replace from={first.pairing as Pairing} to={asking} choose={(pairing) => (setAsking(undefined), setApp(begin(pairing)))} />;
  return app ? <App app={app} homeNotice={<ThisPhone />} /> : null;
}
