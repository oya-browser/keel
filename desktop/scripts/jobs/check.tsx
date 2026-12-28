// Deterministic browser fixture for the job strip, in the application's own window and styles.
// Loaded only by Vite at /scripts/jobs/check.html; `jobFixture.show(name)` moves the job along.
import { createRoot } from 'react-dom/client';
import { useStore, type Lane } from '../../src/store';
import { applyFrames, type Turn } from '../../src/reduce';
import { childScope, type ChildStatus, type Invocation } from '../../src/subagents';
import { App } from '../../src/ui/App';
import '../../src/styles.css';
import '../../src/workspace.css';
import '../../src/ide.css';
import '../../src/attention.css';
import '../../src/delivery.css';

Object.assign(window, { __TAURI_INTERNALS__: { metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } }, transformCallback: () => 1, unregisterCallback: () => {}, invoke: async () => 1 }, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} } });

const project = '/workspace/keel', now = Date.now(), at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const turn = (over: Partial<Turn> = {}): Turn => ({ ...applyFrames({ turns: [] }, [
  { op: 'open', turn: 't', prompt: 'Add rate limiting to the sign-in route' },
  { op: 'text', turn: 't', step: 'a', kind: 'say', append: 'I’ll scope it first, then build it to the plan.' },
]).turns[0], startedAt: at(-250), usage: { context: 1, input: 900, output: 3100, cache_read: 80_000, cache_write: 200 }, ...over });
const run = (id: string, member: string, status: ChildStatus, from: number, to?: number): Invocation => ({ id, member, status, output: 'available', activity: 'Reading src/routes/login.ts', started: at(from), finished: to === undefined ? null : at(to) });
const crew = [run('1', 'pm', 'done', -240, -208), run('2', 'designer', 'done', -205, -160), run('3', 'principal', 'done', -158, -100)];
const review = [...crew, run('4', 'reviewer', 'done', -60, -40), run('5', 'reviewer', 'working', -12)];
const over = [...crew, run('4', 'reviewer', 'done', -60, -40), run('6', 'qa', 'failed', -38, -20)];
const ended = { closed: 'done', ended: true, ms: 250_000 };
const ask = { id: 'p', lane: 'job', session_id: 's', tool: 'Bash', command: 'pnpm add ioredis', input: { command: 'pnpm add ioredis' }, rules: ['Bash(pnpm add:*)'] };

const SCENES: Record<string, { turn?: Turn; children?: Invocation[]; lane?: Partial<Lane> }> = {
  empty: {},
  alone: { turn: turn() },
  helper: { turn: turn(), children: review },
  waiting: { turn: turn(), children: crew, lane: { pending: [ask] as Lane['pending'] } },
  checking: { turn: turn({ closed: 'done', gate: { status: 'running', command: 'make check' } }), children: over, lane: { running: false } },
  done: { turn: turn({ ...ended, gate: { status: 'passed' }, commit: 'abc' }), children: over, lane: { running: false, git: { is_repo: true, branch: 'keel/limit', changes: [], pr: { url: 'https://github.com/o/r/pull/1', head: 'abc' } } } },
  failed: { turn: turn({ ...ended, gate: { status: 'failed' }, shared: 'Checks failed' }), children: over, lane: { running: false } },
  lost: { turn: turn(), children: review, lane: { disconnected: true } },
  many: { turn: turn(), children: Array.from({ length: 16 }, (_, i) => run(`m${i}`, `helper-${i}`, i === 15 ? 'working' : 'done', -200 + i * 10, i === 15 ? undefined : -195 + i * 10)) },
};
const lane = (id: string, scene: typeof SCENES[string], extra: Partial<Lane> = {}): Lane => {
  const base: Lane = { id, project, title: id, session: id, interface: 'chat', agent: 'codex', known: false, isolated: false, jobs: [], queued: [], conv: { turns: scene.turn ? [scene.turn] : [] }, running: true, loaded: true, pending: [], draft: '', ...scene.lane, ...extra };
  return { ...base, subagents: { scope: childScope(base), connected: !base.disconnected, truncated: false, invocations: scene.children ?? [] } };
};
function show(name: string, agent: Lane['agent'] = 'claude') {
  const others = [lane('Make search forgive typos', SCENES.helper), lane('Shrink profile photos', SCENES.done, { unseen: true }), lane('Rename the billing page', SCENES.done, { agent: 'antigravity' })];
  // Claude's helpers are filed by call id; the fixture's are filed by time, so its scenes keep the agent Codex.
  const main = lane('Sign-in limits', SCENES[name], { agent: name === 'alone' ? agent : 'codex' });
  useStore.setState({ projects: { [project]: { path: project, name: 'Keel', lanes: [main, ...others].map((l) => l.id) } }, lanes: Object.fromEntries([main, ...others].map((l) => [l.id, l])), active: main.id, opened: [main.id], order: [project], trusted: { [project]: true }, ensure: async () => ({ port: 1420, token: 'fixture' }), load: () => {} });
}
show(new URLSearchParams(location.search).get('scene') ?? 'helper');
Object.assign(window, { jobFixture: { show, useStore, applyFrames } });
createRoot(document.getElementById('root')!).render(<App />);
