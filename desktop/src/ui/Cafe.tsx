// The café over a lane's conversation: the same job the strip lists, with people doing it.
// Everything in it opens the evidence behind it, and closing it leads back to where the person types.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { useStore } from "../store";
import type { Stage } from "../jobs";
import { useCovered } from "../cover";
import { useReducedMotion } from "../subagents";
import { closeCafe, focusMain } from "../focus-main";
import { Engine, type Condition } from "../cafe/engine";
import type { Bubble } from "../cafe/director";
import type { Scene } from "../cafe/places";
import type { Stage3d } from "../cafe/stage";
import { useFeed } from "../cafe/feed";
import { settle, type Box } from "../cafe/labels";
import { cut } from "../cafe/words";
import { ACTIVITY_CHARS, DRAG_PX, LOAD_QUIET_MS, MIN_HEIGHT, MIN_WIDTH, SHARED_HEIGHT, SHARED_LEAST, SHARED_MOST, SHARED_WORDS } from "../cafe/constants";
import { CAFE_PLATES } from "../design/cafe";
import { Empty } from "./kit";
import { Icon } from "./icons";
import { JobStrip, openStage } from "./JobStrip";
import { CafeScore } from "./CafeScore";
import { useEscape } from "./escape";
import "./Cafe.css";

interface Name { id: string; name: string; label: string; state: string; activity?: string }
/** With more than this many at work, what each is doing is shown for the one pointed at. */
const CROWD = 4, NAME_GAP = 4, BUBBLE_GAP = 10;

export function namesOf(scene: Scene): Name[] {
  const { lead, checks } = scene;
  return [
    ...(lead ? [{ id: "main", name: lead.role, label: lead.label, state: lead.state }] : []),
    ...scene.people.map((person) => ({ id: person.id, name: person.runs > 1 ? `${person.role} ×${person.runs}` : person.role, label: person.label, state: person.state, activity: person.activity && cut(person.activity, ACTIVITY_CHARS) })),
    // Last, so the one behind the counter lifts over those in front and not the other way round.
    ...(checks ? [{ id: "checks", name: checks.role, label: checks.label, state: checks.state }] : []),
  ];
}

/** Puts each name above its person, or beside whatever is already there, the Back button included. Runs once a frame, so it
 *  reads sizes only when the words have changed. */
function useNames(names: Name[], back: React.RefObject<HTMLElement | null>, bubble?: Bubble) {
  const layer = useRef<HTMLDivElement>(null), sizes = useRef(new Map<HTMLElement, { w: number; h: number }>()), corner = useRef<Box[]>([]), aside = useRef(new Map<string, { x: number; y: number }>());
  useLayoutEffect(() => { sizes.current = new Map([...layer.current?.querySelectorAll<HTMLElement>("[data-who]") ?? []].map((node) => [node, { w: node.offsetWidth, h: node.offsetHeight }])); const button = back.current; corner.current = button ? [{ x: button.offsetLeft, y: button.offsetTop, w: button.offsetWidth, h: button.offsetHeight }] : []; });
  const place = useRef((_stage: Stage3d) => {});
  useEffect(() => {
    place.current = (stage) => {
      const width = layer.current?.clientWidth ?? 0, height = layer.current?.clientHeight ?? 0, taken = [...corner.current];
      const put = (node: HTMLElement, id: string, gap: number) => {
        const at = stage.anchor(id), size = sizes.current.get(node); node.style.visibility = at && size ? "visible" : "hidden"; if (!at || !size) return;
        const key = `${id}:${gap}`, wanted = { x: at.x - size.w / 2, y: at.y - gap - size.h, ...size }, home = settle(wanted, [], width, height), box = settle(wanted, taken, width, height, aside.current.get(key));
        aside.current.set(key, { x: box.x - home.x, y: box.y - home.y });
        taken.push(box); node.style.transform = `translate(${Math.round(box.x)}px, ${Math.round(box.y)}px)`;
      };
      const nodes = [...sizes.current.keys()], said = nodes.find((node) => node.dataset.said !== undefined);
      // Someone speaking is named by what they say, so their own name makes way for it.
      if (said) put(said, said.dataset.who!, BUBBLE_GAP);
      for (const node of nodes) if (node.dataset.who === said?.dataset.who) { if (node !== said) node.style.visibility = "hidden"; } else put(node, node.dataset.who!, NAME_GAP);
    };
  }, [names, bubble]);
  return { layer, place };
}

/** One engine for as long as the café is open and can be drawn; `again` starts a fresh one. */
function useEngine(host: React.RefObject<HTMLDivElement | null>, still: boolean, again: number, frame: React.RefObject<(stage: Stage3d) => void>) {
  const [engine, setEngine] = useState<Engine>(), [condition, setCondition] = useState<Condition>("loading"), [done, setDone] = useState(0), [bubble, setBubble] = useState<Bubble>(), [slow, setSlow] = useState(false);
  useEffect(() => {
    setCondition("loading"); setDone(0); setBubble(undefined); setSlow(false);
    const made = new Engine({ condition: setCondition, progress: setDone, bubble: setBubble, frame: (stage) => frame.current(stage), slow: () => setSlow(true) }, still);
    host.current?.prepend(made.canvas); setEngine(made); void made.open();
    return () => { made.close(); setEngine(undefined); };
  }, [host, still, again, frame]);
  return { engine, condition, done, bubble, slow, quiet: () => setSlow(false) };
}

/** Drawn only while it is on screen, uncovered and big enough to mean anything. */
function useShown(host: React.RefObject<HTMLDivElement | null>, engine?: Engine) {
  const covered = useCovered(), [room, setRoom] = useState<boolean>();
  useEffect(() => {
    const node = host.current; if (!node || !engine) return;
    const fit = () => { const { clientWidth: w, clientHeight: h } = node; engine.resize(w, h); setRoom(w === 0 ? undefined : w >= MIN_WIDTH && h >= MIN_HEIGHT); };
    const observer = new ResizeObserver(fit); fit(); observer.observe(node); return () => observer.disconnect();
  }, [host, engine]);
  useEffect(() => {
    const show = () => engine?.show(!!room && !covered && !document.hidden);
    show(); document.addEventListener("visibilitychange", show); return () => document.removeEventListener("visibilitychange", show);
  }, [engine, room, covered]);
  return room;
}

/** Above a chat, how tall the café is: half of what the two share, or nothing while a question or a
 *  small window leaves room for the words alone. Over a terminal it covers everything. */
function useShare(layer: React.RefObject<HTMLElement | null>, terminal: boolean) {
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    const own = layer.current, both = own?.parentElement; if (terminal || !own || !both) return setHeight(undefined);
    const observer = new ResizeObserver(() => fit());
    const fit = () => {
      // With a helper's column open the wrapper has no box of its own, so what is shared is this and the words.
      const words = both.querySelector<HTMLElement>(".chat-grid-main"); if (words) observer.observe(words);
      const all = both.clientHeight || own.offsetHeight + (words?.clientHeight ?? 0), wide = both.clientWidth || words?.clientWidth || 0;
      setHeight(all < SHARED_HEIGHT || wide < MIN_WIDTH ? 0 : Math.min(SHARED_MOST, Math.max(Math.min(SHARED_LEAST, all - SHARED_WORDS), Math.round(all / 2))));
    };
    fit(); observer.observe(both); return () => observer.disconnect();
  }, [layer, terminal]);
  return height;
}

/** A press that moves is a look around; one that does not opens whoever is under it. */
function useLook(engine: Engine | undefined, open: (id: string) => void) {
  const from = useRef<{ x: number; y: number; moved: boolean }>(undefined);
  const end = () => { from.current = undefined; engine?.drag(false); };
  return {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => { if (event.button || (event.target as Element).tagName !== "CANVAS") return; from.current = { x: event.clientX, y: event.clientY, moved: false }; event.currentTarget.setPointerCapture(event.pointerId); },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const at = from.current, box = event.currentTarget.getBoundingClientRect(); engine?.point({ x: event.clientX - box.left, y: event.clientY - box.top }); if (!at) return;
      const dx = event.clientX - at.x, dy = event.clientY - at.y; if (!at.moved && Math.hypot(dx, dy) <= DRAG_PX) return;
      engine?.drag(true); engine?.look(dx, dy); from.current = { x: event.clientX, y: event.clientY, moved: true };
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
      const pressed = from.current && !from.current.moved, box = event.currentTarget.getBoundingClientRect(); end(); if (!pressed) return;
      const id = engine?.pick(event.clientX - box.left, event.clientY - box.top); if (id) open(id);
    },
    onPointerCancel: end,
    onPointerLeave: () => engine?.point(),
  };
}

function Loading({ done }: { done: number }) {
  const [late, setLate] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLate(true), LOAD_QUIET_MS); return () => clearTimeout(timer); }, []);
  return late ? <div className="cafe-over" role="status">Opening the café… <span className="num" aria-hidden="true">{Math.round(done * 100)}%</span></div> : null;
}
/** Why there is no picture, and what can be done about it. */
function Trouble({ condition, room, retry }: { condition: Condition; room?: boolean; retry: () => void }) {
  const again = <button className="primary" onClick={retry}>Try again</button>;
  if (condition === "none") return <Empty title="The café needs 3D graphics, which aren't available here.">The job strip shows the same job.</Empty>;
  if (condition === "failed") return <Empty title="The café's artwork didn't load." action={again} />;
  if (condition === "lost") return <Empty title="The graphics system stopped the café." action={again} />;
  return room === false ? <Empty title="Not enough room for the café." /> : null;
}

export default function Cafe({ lane, showAttention, activate }: { lane: string; showAttention: () => void; activate: (lane: string) => void }) {
  // Focusable, so a press on the picture leaves Escape working.
  const layerRef = useRef<HTMLElement>(null), host = useRef<HTMLDivElement>(null), back = useRef<HTMLButtonElement>(null), still = useReducedMotion(), [again, setAgain] = useState(0);
  const terminal = useStore((s) => s.lanes[lane]?.interface === "terminal"), frame = useRef((_stage: Stage3d) => {});
  const { engine, condition, done, bubble, slow, quiet } = useEngine(host, still, again, frame), room = useShown(host, engine);
  const { job, scene, news, score, wins } = useFeed(lane, engine), names = namesOf(scene), { layer, place } = useNames(names, back, bubble);
  useEffect(() => { frame.current = (stage) => place.current(stage); }, [place]);
  // Above a chat it is part of the page, and opening it must not take the keyboard from the composer.
  useEffect(() => { if (terminal) back.current?.focus(); }, [terminal]);
  const height = useShare(layerRef, terminal), leave = terminal ? "Back to terminal" : "Hide café";
  const open = (id: string) => { if (id === "robot") return engine?.poke(); const stage: Stage | undefined = job?.stages.find((other) => other.id === id); if (stage) openStage(lane, stage, activate, showAttention); };
  const escape = useEscape(() => terminal ? closeCafe(lane) : focusMain(lane)), look = useLook(engine, open), ready = condition === "ready" && room !== false;
  return <section ref={layerRef} tabIndex={-1} className={`cafe${terminal ? "" : " is-shared"}`} style={{ ...CAFE_PLATES, height, display: height === 0 ? "none" : undefined } as CSSProperties} aria-label="Café" onKeyDown={escape.onKeyDown} onKeyUp={escape.onKeyUp}>
    {terminal && <JobStrip key={lane} lane={lane} showAttention={showAttention} activate={activate} />}
    <div className={`cafe-scene${ready ? " is-ready" : ""}`} ref={host} {...look}>
      {ready && <div className={`cafe-names${names.filter((name) => name.state === "working").length > CROWD ? " is-crowded" : ""}`} ref={layer} aria-hidden="true">
        {names.map(({ id, name, label, state, activity }) => <button key={id} tabIndex={-1} data-who={id} className={`cafe-name is-${state}`} onClick={() => open(id)}>
          <strong>{state === "failed" && <Icon name="x-circle" size={12} />}{name}</strong><small>{activity || (label.startsWith(name) ? label.slice(name.length).trim() : label)}</small>
        </button>)}
        {bubble && <p className="cafe-said" data-said data-who={bubble.who}><strong>{bubble.name}</strong> {bubble.text}</p>}
      </div>}
      {ready && <CafeScore score={score} wins={wins} />}
      {condition === "loading" && <Loading key={again} done={done} />}
      <Trouble condition={condition} room={room} retry={() => { layerRef.current?.focus(); setAgain((n) => n + 1); }} />
      {ready && !job && <p className="cafe-over is-low">No job yet. Send a message to start one.</p>}
      {ready && scene.more > 0 && <button className="cafe-more" onClick={showAttention}>+{scene.more} more in the job strip</button>}
      {ready && slow && <div className="cafe-over is-low" role="status">The café is running slowly here. <button onClick={() => closeCafe(lane)}>{leave}</button><button onClick={quiet}>Keep it open</button></div>}
      {terminal && <button ref={back} className="cafe-back" onClick={() => closeCafe(lane)}>{leave}</button>}
      <p className="sr-only" role="log" aria-live="polite">{news.map(({ id, text }) => <span key={id}>{text}. </span>)}</p>
    </div>
  </section>;
}
