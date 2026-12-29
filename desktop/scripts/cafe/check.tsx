// The café in the application's own window, over jobs that need no daemon. Loaded only by Vite at
// /scripts/cafe/check.html; `cafeFixture.play()` runs a whole job, `show(name)` jumps to one stage.
import { createRoot } from 'react-dom/client';
import { show as showJob, SCENES, run, turn } from '../jobs/scenes';
import { useStore } from '../../src/store';
import { Engine } from '../../src/cafe/engine';
import { App } from '../../src/ui/App';
import '../../src/styles.css';
import '../../src/workspace.css';
import '../../src/ide.css';
import '../../src/attention.css';
import '../../src/delivery.css';

const done = (id: string, member: string) => run(id, member, 'done', -60, -5), busy = (id: string, member: string) => run(id, member, 'working', -5);
/** Each step of a job, in the order a real one takes them. */
const STORY = [[], [busy('1', 'designer')], [done('1', 'designer'), busy('2', 'reviewer')], [done('1', 'designer'), done('2', 'reviewer'), busy('3', 'qa'), busy('4', 'principal')], [done('1', 'designer'), done('2', 'reviewer'), run('3', 'qa', 'failed', -60, -5), done('4', 'principal')]];
// One turn throughout: a new one is a new job, which rightly clears the room.
const one = turn();
const TEAM = ['pm', 'designer', 'principal', 'reviewer', 'security', 'qa', 'reliability', 'oya-browser'];
SCENES.team = { turn: one, children: TEAM.map((name, i) => busy(`t${i}`, name)) };
SCENES.teamdone = { turn: { ...one, closed: 'done', ended: true, ms: 250_000, gate: { status: 'passed' } } as typeof one, children: TEAM.map((name, i) => done(`t${i}`, name)), lane: { running: false } };
STORY.forEach((children, i) => { SCENES[`story${i}`] = { turn: one, children }; });
/** With an address to ask for a helper's words, which the fixture answers below. */
function show(name: string) {
  showJob(name);
  useStore.setState((s) => ({ projects: Object.fromEntries(Object.entries(s.projects).map(([id, project]) => [id, { ...project, endpoint: { port: 1420, token: 'fixture' } }])) }));
}
const SAID: Record<string, string> = { 1: '**Layout is ready.** One column, and the button stays in reach.', 2: 'No defects. The limit holds under load.', 4: 'Keep the counter in the store, not the route.' };
const real = window.fetch;
window.fetch = async (input, init) => {
  if (!String(input).includes('/api/session/subagents/output')) return real(input, init);
  const { invocations } = JSON.parse(String(init?.body)) as { invocations: string[] };
  return new Response(JSON.stringify(Object.fromEntries(invocations.map((id) => [id, { items: [{ kind: 'text', text: SAID[id] ?? 'Done.' }], availability: 'available', truncated: false }]))));
};
/** Milliseconds between steps: long enough to walk, talk and walk back. */
const STEP = 11_000;
const play = (step = STEP) => STORY.forEach((_, i) => setTimeout(() => show(`story${i}`), i * step));
show(new URLSearchParams(location.search).get('scene') ?? 'helper');
Object.assign(window, { cafeFixture: { show, play, useStore, Engine } });
createRoot(document.getElementById('root')!).render(<App />);
