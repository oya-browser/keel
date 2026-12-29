// Turns a lane's job into the café's scene, and fetches what a helper said when it finished.
import { useCallback, useEffect, useRef, useState } from "react";
import { useJob, type Job } from "../jobs";
import { useStore, type Lane } from "../store";
import { readOutputs } from "../subagents";
import type { Engine } from "./engine";
import { sceneOf, type Person, type Scene } from "./places";
import { checksFailed, keepScore, levelOf, readScore, tally, winsOf, type Score, type Win } from "./score";
import { cut, plain, speechOf } from "./words";

const live = (person?: Person) => person?.state === "working" || person?.state === "waiting";
/** What the lead asked of a helper. Only Claude files that, on the call that started it. */
function askedOf(lane: Lane | undefined, scene: Scene): Record<string, string | undefined> {
  const calls = lane?.conv.turns.at(-1)?.calls ?? {};
  return Object.fromEntries(scene.people.map((person) => {
    const id = person.invocation?.replace(/^claude:/, ""), said = id && Object.hasOwn(calls, id) ? calls[id].input?.description : undefined;
    return [person.id, typeof said === "string" ? cut(plain(said)) || undefined : undefined];
  }));
}

/** Quietly nothing on any failure: an unread report is silence, never an invented line. */
async function wordsOf(lane: string, invocation: string, signal: AbortSignal): Promise<string | undefined> {
  const state = useStore.getState(), source = state.lanes[lane], ep = source && state.projects[source.project]?.endpoint;
  if (!source?.session || !ep) return;
  try { return speechOf((await readOutputs(ep, { parent: source.session, agent: source.agent ?? "claude", wt: source.wt }, [invocation], signal))[invocation]); } catch { return; }
}

/** Endings and closing words kept for a screen reader, which reads each as it is added. */
const NEWS_KEPT = 6, WINS_MS = 4000, WINS_SHOWN = 3;
export interface News { id: number; text: string }
/** The score, and what was earned in the last few seconds. `count` returns the level when it went up. */
function useScore(engine: Engine | undefined) {
  const [score, setScore] = useState(readScore), [wins, setWins] = useState<Win[]>([]);
  useEffect(() => { if (!wins.length) return; const timer = setTimeout(() => setWins([]), WINS_MS); return () => clearTimeout(timer); }, [wins]);
  const count = useCallback((was: Job | undefined, job: Job | undefined, tell: (text: string) => void) => {
    if (!engine || !job) return;
    // Read again each time: another window may have counted this already. Points count once; each window celebrates.
    const old = readScore(), won = winsOf(was, job), now = tally(old, won, checksFailed(was, job)), { level } = levelOf(now.points);
    if (now.points !== old.points || now.streak !== old.streak) keepScore(now);
    setScore((shown) => shown.points === now.points && shown.streak === now.streak ? shown : now);
    // Points for a job that finished while nobody was looking arrive quietly: a party is for watching.
    if (was && won.length) { setWins((shown) => [...shown, ...won].slice(-WINS_SHOWN)); won.forEach((win) => engine.win(win.who, win.party)); }
    if (was && level > levelOf(old.points).level) tell(`Level ${level}`);
  }, [engine]);
  return { score, wins, count };
}
/** `news` is what ended and what was said in this job, for anyone listening rather than watching. */
export function useFeed(lane: string, engine: Engine | undefined): { job?: Job; scene: Scene; news: News[]; score: Score; wins: Win[] } {
  const job = useJob(lane), [scene, setScene] = useState<Scene>(() => sceneOf(job)), [news, setNews] = useState<News[]>([]), before = useRef<{ lane: string; scene: Scene; job?: Job; engine?: Engine }>(undefined), { score, wins, count } = useScore(engine);
  const told = useRef(0), tell = (text: string) => { const id = ++told.current; setNews((old) => [...old, { id, text }].slice(-NEWS_KEPT)); };
  const reading = useRef(new AbortController());
  useEffect(() => { const reads = reading.current = new AbortController(); return () => reads.abort(); }, [lane, engine]);
  useEffect(() => {
    const was = before.current?.lane === lane ? before.current : undefined, next = sceneOf(job, was?.scene);
    // Coming back from a lost connection, or to another lane, people are where they are: nothing is replayed.
    const still = was?.engine !== engine || was?.scene.lead?.state === "reconnecting" || next.lead?.state === "reconnecting";
    engine?.set(next, { still, asked: askedOf(useStore.getState().lanes[lane], next) });
    before.current = { lane, scene: next, job, engine }; setScene(next);
    if (was?.scene.turn !== next.turn) setNews((old) => old.length ? [] : old);
    const same = was && !still && was.scene.turn === next.turn ? was : undefined;
    count(same?.job, job, tell);
    if (!same) return;
    for (const person of next.people) {
      if (person.state === "working" || person.state === "waiting" || !live(same.scene.people.find((other) => other.id === person.id))) continue;
      tell(`${person.role}: ${person.label.toLowerCase()}`);
      if (person.state !== "done" || !person.invocation) continue;
      const signal = reading.current.signal;
      void wordsOf(lane, person.invocation, signal).then((text) => { if (!text || signal.aborted) return; engine?.say(person.id, text); tell(`${person.role} says: ${text}`); });
    }
  }, [job, lane, engine, count]);
  return { job, scene, news, score, wins };
}
