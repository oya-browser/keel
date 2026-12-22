// Exercise the Codex adapter without launching a provider or executing the commands it reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Codex, appServerArgs, historyFrames, script } from './codex.mjs';

test('streamed text is not duplicated by the completed item', async () => {
  const events = [];
  const c = new Codex((event, data) => events.push({ event, data }), () => {});
  await c.message({ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: '**Hello**' } });
  await c.message({ method: 'item/completed', params: { item: { id: 'm1', type: 'agentMessage', text: '**Hello**' } } });
  assert.equal(events.length, 1);
  assert.equal(events[0].data[0].append, '**Hello**');
});

test('a spawned member thread neither ends the turn nor speaks for it', async () => {
  const events = [];
  const c = new Codex((event, data) => events.push({ event, data }), () => {});
  c.thread = 'parent';
  await c.message({ method: 'item/agentMessage/delta', params: { threadId: 'child', itemId: 'm1', delta: 'not mine' } });
  await c.message({ method: 'turn/completed', params: { threadId: 'child', turn: { id: 't', status: 'completed' } } });
  assert.equal(events.length, 0);
  await c.message({ method: 'item/agentMessage/delta', params: { threadId: 'parent', itemId: 'm2', delta: 'mine' } });
  assert.equal(events.length, 1);
});

test('a child thread approval request is still answered', async () => {
  const sent = [];
  const c = new Codex(() => {}, async () => ({ decision: 'decline' }));
  c.thread = 'parent';
  c.write = (value) => sent.push(value);
  await c.message({ id: 5, method: 'item/commandExecution/requestApproval', params: { threadId: 'child', command: 'ls' } });
  assert.deepEqual(sent, [{ id: 5, result: { decision: 'decline' } }]);
});

test('approval returns the exact provider decision and request id', async () => {
  const sent = [];
  const amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['git', 'fetch'] } };
  let offered;
  const c = new Codex(() => {}, async (_tool, _command, _input, choices) => { offered = choices; return { decision: amendment }; });
  c.write = (value) => sent.push(value);
  await c.message({ id: 47, method: 'item/commandExecution/requestApproval', params: { command: 'git fetch', availableDecisions: [amendment, 'decline'] } });
  assert.deepEqual(offered[0].value, amendment);
  assert.deepEqual(sent, [{ id: 47, result: { decision: amendment } }]);
});

test('multi-question answers retain provider question ids', async () => {
  const sent = [];
  const c = new Codex(() => {}, async () => ({ answers: { 'Which branch?': 'develop', 'Run checks?': 'Yes' } }));
  c.write = (value) => sent.push(value);
  await c.message({ id: 9, method: 'item/tool/requestUserInput', params: { questions: [{ id: 'branch', question: 'Which branch?' }, { id: 'checks', question: 'Run checks?' }] } });
  assert.deepEqual(sent[0].result.answers, { branch: { answers: ['develop'] }, checks: { answers: ['Yes'] } });
});

test('unknown server requests fail explicitly without authorizing work', async () => {
  const sent = [], events = [];
  const c = new Codex((event) => events.push(event), () => { throw new Error('must not approve'); });
  c.write = (value) => sent.push(value);
  await c.message({ id: 99, method: 'new/approval', params: {} });
  assert.equal(sent[0].error.code, -32601);
  assert.ok(events.includes('fatal'));
});

test('identical question labels retain distinct answers by provider id', async () => {
  const sent = [];
  const c = new Codex(() => {}, async () => ({ answers: { first: 'A', second: 'B' } }));
  c.write = (value) => sent.push(value);
  await c.message({ id: 10, method: 'item/tool/requestUserInput', params: { questions: [{ id: 'first', question: 'Choose' }, { id: 'second', question: 'Choose' }] } });
  assert.deepEqual(sent[0].result.answers, { first: { answers: ['A'] }, second: { answers: ['B'] } });
});

test('interrupt and steer target the current thread and turn', async () => {
  const requests = [];
  const c = new Codex(() => {}, () => {});
  c.thread = 'thread-1'; c.turn = 'turn-2';
  c.rpc = async (method, params) => requests.push({ method, params });
  await c.steer('Use the existing component'); await c.interrupt();
  assert.equal(requests[0].params.expectedTurnId, 'turn-2');
  assert.equal(requests[1].params.threadId, 'thread-1');
});

test('resumed terminal history retains prompt, tools and final reply in order', () => {
  const frames = historyFrames([{ id: 't1', status: 'completed', items: [
    { type: 'userMessage', content: [{ type: 'text', text: 'Inspect it' }] },
    { type: 'commandExecution', id: 'c1', command: 'pwd', status: 'completed', aggregatedOutput: '/repo' },
    { type: 'agentMessage', id: 'm1', text: 'Done' },
  ] }]);
  assert.deepEqual(frames.map((f) => f.op), ['open', 'call', 'result', 'text', 'close']);
  assert.equal(frames[0].prompt, 'Inspect it');
  assert.ok(frames.every((f) => f.turn === 't1'));
});

test('empty reasoning does not create a disclosure in live output or history', async () => {
  const events = [];
  const c = new Codex((event, data) => events.push({ event, data }), () => {});
  const item = { id: 'r1', type: 'reasoning', summary: [], content: [], encryptedContent: 'opaque' };
  await c.message({ method: 'item/reasoning/summaryTextDelta', params: { itemId: 'r1', delta: '' } });
  await c.message({ method: 'item/completed', params: { item } });
  assert.deepEqual(events, []);
  assert.deepEqual(historyFrames([{ id: 't1', status: 'completed', items: [item] }]).map((f) => f.op), ['open', 'close']);
});

test('reasoning falls back from an empty summary to available text', () => {
  const frames = historyFrames([{ id: 't1', status: 'completed', items: [
    { id: 'r1', type: 'reasoning', summary: [], content: ['Checking the project configuration.'] },
    { id: 'r2', type: 'reasoning', summary: [{ text: 'Reviewing the result.' }], content: [] },
  ] }]);
  assert.deepEqual(frames.filter((f) => f.op === 'text').map((f) => f.append), ['Checking the project configuration.', 'Reviewing the result.']);
});

test('an empty delta does not suppress the completed reasoning summary', async () => {
  const events = [];
  const c = new Codex((event, data) => events.push({ event, data }), () => {});
  await c.message({ method: 'item/reasoning/summaryTextDelta', params: { itemId: 'r1', delta: '' } });
  await c.message({ method: 'item/completed', params: { item: { id: 'r1', type: 'reasoning', summary: ['Checking the files.'] } } });
  assert.equal(events.length, 1);
  assert.equal(events[0].data[0].append, 'Checking the files.');
});

test('streamed reasoning stays ordered without duplicating the completed summary', async () => {
  const events = [];
  const c = new Codex((event, data) => events.push({ event, data }), () => {});
  for (const delta of ['Checking ', 'the files.']) await c.message({ method: 'item/reasoning/summaryTextDelta', params: { itemId: 'r1', delta } });
  await c.message({ method: 'item/completed', params: { item: { id: 'r1', type: 'reasoning', summary: ['Checking the files.'] } } });
  assert.equal(events.map((e) => e.data[0].append).join(''), 'Checking the files.');
  assert.ok(events.every((e) => e.data[0].kind === 'think'));
});

test('a command is asked about without the shell Codex wraps it in', () => {
  assert.equal(script(['/bin/zsh', '-lc', 'git status --short']), 'git status --short');
  assert.equal(script("/bin/zsh -lc 'git status'"), 'git status');
  assert.equal(script('/bin/bash -c "npm test"'), 'npm test');
  assert.equal(script('/bin/zsh -lc git status'), undefined);
  assert.equal(script('/bin/zsh -lc ls'), 'ls');
  assert.equal(script('git status'), 'git status');
  assert.equal(script(['git', 'status']), 'git status');
  // Quoting it cannot read is Codex's own card, never a guess.
  assert.equal(script(`/bin/zsh -lc 'a'"$(rm x)"'b'`), undefined);
  assert.equal(script('/bin/zsh -lc "echo $(rm x)"'), undefined);
  assert.equal(script(['ls', '$(rm x)']), undefined);
  assert.equal(script(''), undefined);
  // Only the system's shells are stepped over; one from the repository is Codex's card.
  assert.equal(script(['./tools/zsh', '-lc', 'git status']), undefined);
  assert.equal(script("/tmp/x/zsh -lc 'git status'"), undefined);
  assert.equal(script("zsh -lc 'git status'"), undefined);
});

const PROCESS_CHECK = "ps -axo pid,ppid,etime,comm | grep -E 'npm |test-server|node --test|^ *4586(7|8)' | head -21";
const WRAPPED_CHECK = `/bin/zsh -lc "ps -axo pid,ppid,etime,comm | grep -E 'npm |test-server|node --test|"'^ *4586(7|8)'"' | head -21"`;
const APPROVE = 'item/commandExecution/requestApproval';

test('one script split across adjacent quotes reaches policy exactly as it does in argv', () => {
  const expected = script(['/bin/zsh', '-lc', PROCESS_CHECK]);
  assert.equal(expected, PROCESS_CHECK);
  assert.equal(script(WRAPPED_CHECK), expected);
  for (const apostrophe of [`'"'"'`, "'\\''"]) {
    assert.equal(script(`/bin/bash -c '${PROCESS_CHECK.replaceAll("'", apostrophe)}'`), expected);
  }
  assert.equal(script(String.raw`/bin/zsh -lc "rg -n \"one|two\" src"`), 'rg -n "one|two" src');
  assert.equal(script(`/bin/sh -c "echo "'$HOME'`), 'echo $HOME');
});

test('dynamic or incomplete shell words and extra arguments still require a provider decision', () => {
  for (const body of [`'echo '"$HOME"`, '"echo `pwd`"', '"echo $(pwd)"', '"echo \\q"', "'ls' extra",
    "'ls'\n'pwd'", "'ls' && pwd", "'ls'\\", "'ls'\"", "''\"\"", "'a\0b'", "''".repeat(20000) + '"']) {
    assert.equal(script('/bin/zsh -lc ' + body), undefined, body.slice(0, 80));
  }
});

test('each repeated approval checks current policy and a later denial is final', async () => {
  const sent = [], checks = [];
  const c = new Codex(() => {}, assert.fail, async (...args) => {
    checks.push(args);
    return checks.length <= 2 ? 'allow' : { reason: 'Denied by rule' };
  });
  c.thread = 'resumed'; c.mode = 'acceptEdits';
  c.write = ({ result }) => sent.push(result.decision);
  for (const id of [1, 2, 3]) {
    await c.message({ id, method: APPROVE, params: { command: WRAPPED_CHECK, approvalId: String(id) } });
    assert.deepEqual(checks.at(-1), ['Bash', { command: PROCESS_CHECK }, String(id), 'codex', c.thread]);
  }
  assert.deepEqual(sent, ['accept', 'accept', 'decline']);
});

test('unavailable decisions, uncertain scripts and protected request types retain provider choices', async () => {
  const amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['ps'] } };
  const availableDecisions = ['accept', amendment, 'cancel'];
  for (const [mode, method, extra, expected] of [
    ['acceptEdits', APPROVE, {}, 1],
    ['acceptEdits', APPROVE, { command: WRAPPED_CHECK + ' extra' }, 0],
    ['acceptEdits', APPROVE, { kind: 'writeStdin' }, 0],
    ['acceptEdits', 'item/fileChange/requestApproval', {}, 0],
    ['plan', APPROVE, {}, 0],
  ]) {
    let checked = 0, sent;
    const params = { command: WRAPPED_CHECK, availableDecisions, reason: 'Check processes', ...extra };
    const c = new Codex(() => {}, async (_tool, shown, input, choices) => {
      assert.equal(input, params);
      if (extra.command) assert.equal(shown, extra.command);
      assert.deepEqual(choices.map(({ value }) => value), availableDecisions);
      return { decision: 'cancel' };
    }, async () => { checked++; });
    c.mode = mode;
    c.write = (message) => { sent = message; };
    await c.message({ id: 1, method, params });
    assert.equal(checked, expected);
    assert.deepEqual(sent, { id: 1, result: { decision: 'cancel' } });
  }
});

test('a sandboxed command is asked of Keel first, unwrapped, and its answer is final', async () => {
  const sent = []; const asked = [];
  const c = new Codex(() => {}, async () => { throw new Error('the local card must not show'); },
    async (...args) => { asked.push(args); return 'allow'; });
  c.thread = 'th'; c.mode = 'acceptEdits';
  c.write = (value) => sent.push(value);
  await c.message({ id: 7, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', itemId: 'i', command: "/bin/zsh -lc 'git status'" } });
  assert.deepEqual(asked[0].slice(0, 2), ['Bash', { command: 'git status' }]);
  assert.equal(asked[0][3], 'codex');
  assert.deepEqual(sent.at(-1), { id: 7, result: { decision: 'accept' } });
});

test('the App Server is started with Keel\'s overrides before its own arguments', () => {
  assert.deepEqual(appServerArgs({ codexArgs: ['-c', 'mcp_servers.keel.url="u"'] }), ['-c', 'mcp_servers.keel.url="u"', 'app-server', '--stdio']);
  assert.deepEqual(appServerArgs({}), ['app-server', '--stdio']);
});

test('a Codex subagent is an Agent row named for it and works until it finishes', async () => {
  const events = [];
  const c = new Codex((event, data) => events.push(...(event === 'turn' ? data : [])), () => {});
  c.thread = 'main';
  const sub = (kind, id) => ({ method: 'item/completed', params: { threadId: 'main', item: { type: 'subAgentActivity', id, kind, agentThreadId: 'A1', agentPath: '/root/pm' } } });
  await c.message({ method: 'item/started', params: { threadId: 'main', item: { type: 'subAgentActivity', id: 'call_1', kind: 'started', agentThreadId: 'A1', agentPath: '/root/pm' } } });
  await c.message(sub('started', 'call_1'));
  assert.ok(events.some((o) => o.op === 'call' && o.tool === 'Agent' && o.input.subagent_type === 'pm'));
  assert.ok(events.some((o) => o.op === 'background' && o.id === 'A1' && o.agent === 'pm' && o.running));
  assert.equal(events.filter((o) => o.op === 'call').length, 1, 'started and completed items of one start are one row');
  await c.message(sub('completed', 'subagent-completed-x'));
  assert.ok(events.some((o) => o.op === 'background' && o.id === 'A1' && o.running === false));
});

test('a subagent still working when the App Server exits stops working', () => {
  const events = [];
  const c = new Codex((event, data) => events.push(...(event === 'turn' ? data : [])), () => {});
  c.agents.add('A1');
  c.fail(new Error('gone'));
  assert.ok(events.some((o) => o.op === 'background' && o.id === 'A1' && o.running === false));
});

test('an MCP call is named the way Claude Code names one', () => {
  const events = [];
  const c = new Codex((event, data) => events.push(...(event === 'turn' ? data : [])), () => {});
  c.item({ type: 'mcpToolCall', id: 'x', server: 'keel', tool: 'browser_read', status: 'completed', result: {} }, true);
  assert.equal(events.find((o) => o.op === 'call').tool, 'mcp__keel__browser_read');
});
test('going back to the default effort after a raised one resets it', () => {
  const c = new Codex(() => {}, () => {}, () => {}, () => {}, () => {});
  assert.equal(c.effortFor(undefined), null);
  assert.equal(c.effortFor('high'), 'high');
  assert.equal(c.effortFor(undefined), 'medium');
  assert.equal(c.effortFor(undefined), null);
  assert.equal(c.effortFor('max'), 'xhigh');
});

test('a streamed file patch retains the item id, recorded lines and declined outcome on replay', async () => {
  const frames = [];
  const c = new Codex((event, ops) => frames.push(...ops), () => {});
  const item = { id: 'p', type: 'fileChange', status: 'declined', changes: [{ path: 'a', kind: { type: 'add' }, diff: 'new\n' }] };
  await c.message({ method: 'item/started', params: { item: { ...item, changes: [] } } });
  await c.message({ method: 'item/fileChange/patchUpdated', params: { itemId: item.id, changes: item.changes } });
  await c.message({ method: 'item/completed', params: { item } });
  assert.deepEqual(frames.map((f) => [f.op, f.id]), [['call', 'p'], ['call', 'p'], ['call', 'p'], ['result', 'p']]);
  assert.deepEqual(frames[1].input.changes, item.changes);
  assert.deepEqual(frames[1].writes, ['a']);
  assert.equal(frames.at(-1).state, 'failed');
  const saved = historyFrames([{ id: 't', status: 'completed', items: [item] }]);
  assert.deepEqual(saved.find((f) => f.op === 'call').input.changes, item.changes);
  assert.equal(saved.find((f) => f.op === 'result').state, 'failed');
});

test('malformed patch entries do not take down the rest of a turn', () => {
  for (const changes of [null, [null, { path: 9 }], {}]) {
    const frames = historyFrames([{ id: 't', items: [{ type: 'fileChange', id: 'p', changes }] }]);
    assert.deepEqual(frames.find((f) => f.op === 'call').writes, []);
  }
});

test('an incomplete history patch is never promoted to success', () => {
  for (const status of ['inProgress', 'interrupted']) {
    const item = { id: 'p', type: 'fileChange', status, changes: [{ path: 'a' }] };
    const frames = historyFrames([{ id: 't', status: 'interrupted', items: [item] }]);
    assert.ok(frames.some((f) => f.op === 'call'));
    assert.equal(frames.some((f) => f.op === 'result' && f.state === 'ok'), false);
  }
});

test('a rejected file change retains its failure on replay', () => {
  const item = { type: 'fileChange', id: 'p', status: 'rejected', changes: [{ path: 'a' }] };
  const frames = historyFrames([{ id: 't', status: 'completed', items: [item] }]);
  assert.equal(frames.find((frame) => frame.op === 'result').state, 'failed');
});

test('codex reports one failure once', async () => {
  const events = [];
  const c = new Codex((event, data) => events.push([event, data]), () => {});
  const message = 'unexpected status 401 Unauthorized';
  await c.message({ method: 'error', params: { error: { message }, willRetry: false } });
  await c.message({ method: 'turn/completed', params: { turn: { id: 't', status: 'failed', error: { message } } } });
  assert.deepEqual(events, [['fatal', message], ['end', { code: 1 }]]);
});

test('a refused sign-in is not retried, and ends as a failure rather than a stop', async () => {
  const events = []; let interrupts = 0;
  const c = new Codex((event, data) => events.push([event, data]), () => {});
  c.interrupt = async () => { interrupts++; };
  await c.message({ method: 'error', params: { error: { message: 'stream disconnected' }, willRetry: true } });
  assert.equal(events.length, 0);
  const retry = (n) => c.message({ method: 'error', params: { error: { message: `Reconnecting... ${n}/5`, additionalDetails: '401 Unauthorized' }, willRetry: true } });
  await retry(2);
  assert.equal(interrupts, 0, 'the first may be a token about to be renewed');
  await retry(3); await retry(4);
  await c.message({ method: 'turn/completed', params: { turn: { id: 't', status: 'interrupted' } } });
  assert.equal(interrupts, 1);
  assert.deepEqual(events, [['fatal', '401 Unauthorized'], ['end', { code: 1 }]]);
});
