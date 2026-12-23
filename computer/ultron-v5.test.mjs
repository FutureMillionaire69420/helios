// Ultron v5: memory and reminders, his library in AI mode, the duel and paper tests, mood notes, the daily budget,
// speech hints.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createUltron, runTool, LINE_CATEGORIES, freeIntent} from './ultron.mjs';
import {createMemory} from './memory.mjs';
import {createDialogue} from './dialogue.mjs';

const BASE = 'https://bot.example.com', KEY = 'k'.repeat(32), NOW = Date.UTC(2026, 11, 2, 20, 0); // 3 pm in New York
const spoken = (x) => [...x.matchAll(/<Say[^>]*>(.*?)<\/Say>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()).join(' ');
const mem = (t = () => NOW) => createMemory({now: t});
function call(opts = {}) {
  let t = opts.t || NOW;
  const u = createUltron({random: () => 0, apiKey: '', data: {}, actions: {}, timezone: 'America/New_York', now: () => t, ...opts});
  const id = u.open({}); u.sessions.get(id).callSid = 'S';
  return {u, id, setTime: (x) => { t = x; }, ask: async (speech, extra = {}) => spoken(await u.turn({base: BASE, key: KEY, id, callSid: 'S', speech, voice: 'Polly.Brian', ...extra})),
    raw: (speech) => u.turn({base: BASE, key: KEY, id, callSid: 'S', speech, voice: 'Polly.Brian'})};
}

test('free mode memory: remember, remind, list, forget one, forget everything after a yes', async () => {
  const memory = mem(), {u, ask} = call({memory});
  assert.match(await ask('Remember that the GTA clips go out on Friday'), /^Noted, sir\. I will remember: the GTA clips go out on Friday\./);
  assert.match(await ask('remind me in 20 minutes to check the clips'), /^Very good, sir\. I will remind you in 20 minutes: check the clips\./);
  const r = await ask('remind me to sell everything tomorrow at 9 am');
  assert.match(r, /I will remind you at 9:00 AM tomorrow: sell everything\./, 'a reminder, not an order');
  assert.doesNotMatch(r, /confirm|password/i);
  const list = await ask('what do you remember');
  assert.match(list, /^Here is what you asked me to remember, sir\. First: sell everything, at 9:00 AM tomorrow\. Second: check the clips, in 20 minutes\. Third: the GTA clips go out on Friday\./);
  assert.match(await ask('forget the note about the clips on friday'), /^Forgotten, sir: the GTA clips go out on Friday\./);
  assert.match(await ask('forget everything'), /^Forget all 2 notes, sir\? Say yes to confirm\.$/);
  assert.match(await ask('yes'), /^Done, sir\. 2 notes forgotten\./);
  assert.equal(memory.size(), 0);
  assert.match(await ask('what do you remember'), /not asked me to remember anything yet/);
  u.stop();
});

test('a due reminder is said first, once: at the start of a call and in the middle of one', async () => {
  const memory = mem();
  memory.add('check the Helius dashboard', {dueAt: NOW - 60e3});
  const u = createUltron({random: () => 0, apiKey: '', data: {}, actions: {}, timezone: 'America/New_York', now: () => NOW, memory});
  const id = u.open({}); u.sessions.get(id).callSid = 'S';
  const first = spoken(await u.start({base: BASE, key: KEY, id, callSid: 'S', voice: 'Polly.Brian'}));
  assert.match(first, /^Good afternoon, sir\. Before anything else, sir: you asked me to remind you: check the Helius dashboard\. /);
  const id2 = u.open({}); u.sessions.get(id2).callSid = 'T';
  assert.doesNotMatch(spoken(await u.start({base: BASE, key: KEY, id: id2, callSid: 'T', voice: 'Polly.Brian'})), /remind you/, 'heard once');
  memory.add('stretch your legs', {dueAt: NOW - 1});
  const mid = spoken(await u.turn({base: BASE, key: KEY, id: id2, callSid: 'T', speech: 'how much profit today', voice: 'Polly.Brian'}));
  assert.match(mid, /^Before anything else, sir: you asked me to remind you: stretch your legs\. /);
  u.stop();
});

test('free mode: the DIP vs FCAT duel and the paper tests', async () => {
  const data = {
    duel: () => ({leader: 'fcat', dip: {trades: 9, wins: 4, pnlSol: -0.05, open: 0}, fcat: {trades: 12, wins: 7, pnlSol: 0.31, open: 1}}),
    tests: () => [{name: 'Buy the dip', verdict: 'SUPPORTED on newer unseen trades', supported: true, best: '10% dip, then the first uptick, give up after 60 s'}, {name: 'Hour of day', supported: false}],
  };
  const {u, ask} = call({data});
  assert.equal(freeIntent('how is FCAT doing'), 'duel'); assert.equal(freeIntent('what have you tested'), 'tests');
  assert.match(await ask('how is the duel going'), /FCAT leads, sir\. DIP: 9 trades, 4 won, .*FCAT: 12 trades, 7 won, .*holding 1 coin\./);
  assert.match(await ask('tell me about the paper tests'), /running 2 paper tests, sir\. Supported on trades it had never seen: Buy the dip, best version 10% dip, then the first uptick/);
  u.stop();
  const {u: u2, ask: ask2} = call({data: {}});
  assert.match(await ask2('how is the duel'), /duel is off/); u2.stop();
});

test('AI tools: remember with a time in words, recall, forget, and fresh lines from the library', async () => {
  const memory = mem(), lib = createDialogue({random: () => 0.5}), session = {};
  const data = {memory, timezone: 'America/New_York', now: () => NOW, line: (c, m) => lib.line(c, {session, mood: m, followUp: false})};
  assert.match(await runTool('remember', {text: 'check the clips', when: 'in 20 minutes'}, data), /Saved reminder: "check the clips", due in 20 minutes/);
  assert.match(await runTool('remember', {text: 'GTA clips on Friday'}, data), /Saved note: "GTA clips on Friday"/);
  assert.match(await runTool('remember', {text: 'x', when: 'whenever'}, data), /Not saved: I could not understand the time "whenever"/);
  const r = JSON.parse(await runTool('recall', {}, data));
  assert.deepEqual(r.map((n) => [n.text, n.due]), [['GTA clips on Friday', null], ['check the clips', 'in 20 minutes']]);
  assert.match(await runTool('forget', {match: 'clips friday'}, data), /Deleted the note: "GTA clips on Friday"/);
  assert.match(await runTool('forget', {match: 'everything'}, data), /Deleted all 1 notes/);
  assert.equal(await runTool('recall', {}, {}), 'Memory is not available.');
  const a = await runTool('ultron_line', {category: 'humor'}, data), b = await runTool('ultron_line', {category: 'humor'}, data);
  assert.ok(a.length > 10 && a !== b, 'two different jokes');
  for (const c of LINE_CATEGORIES) assert.ok(lib.has(c), `library has ${c}`);
});

const reply = (content, usage = {input_tokens: 1000, output_tokens: 50}) => ({ok: true, status: 200, headers: {get: () => null}, json: async () => ({id: 'm', model: 'claude-haiku-5-5', stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', content, usage})});

test('AI mode: the owner\'s mood and due reminders reach the model as bracketed notes; remember runs on his memory', async () => {
  const memory = mem(), bodies = [];
  const queue = [[{type: 'tool_use', id: 'tu1', name: 'remember', input: {text: 'call the bank', when: 'tomorrow at 9 am'}}], [{type: 'text', text: 'Noted, sir.'}], [{type: 'text', text: 'Of course, sir.'}]];
  const u = createUltron({apiKey: 'k', model: 'claude-haiku-5-5', memory, timezone: 'America/New_York', now: () => NOW, data: {}, actions: {},
    fetchImpl: async (url, init) => { bodies.push(JSON.parse(init.body)); return reply(queue.shift()); }});
  const id = u.open({}); u.sessions.get(id).callSid = 'S';
  assert.equal(u.sessions.get(id).mode, 'ai');
  const said = spoken(await u.turn({base: BASE, key: KEY, id, callSid: 'S', speech: 'remind me to call the bank tomorrow morning', voice: 'Polly.Brian'}));
  assert.equal(said, 'Noted, sir.');
  assert.equal(memory.list()[0].text, 'call the bank'); assert.equal(new Date(memory.list()[0].dueAt).toISOString(), '2026-12-03T14:00:00.000Z');
  memory.add('stretch', {dueAt: NOW - 1});
  await u.turn({base: BASE, key: KEY, id, callSid: 'S', speech: 'I am so stressed today', voice: 'Polly.Brian'});
  const last = bodies.at(-1).messages.at(-1).content;
  assert.match(last, /^\[Reminders the owner asked for are due now; tell him first: stretch\.\] \[The owner sounds upset or stressed\.\] I am so stressed today$/);
  assert.match(bodies[0].system, /call remember/); assert.ok(bodies[0].tools.some((x) => x.name === 'ultron_line'));
  u.stop();
});

test('the daily budget: past ULTRON_DAILY_USD the call switches to his own lines, and new calls start that way', async () => {
  let t = NOW;
  const u = createUltron({apiKey: 'k', model: 'claude-haiku-5-5', dailyUsd: 0.00001, random: () => 0, now: () => t, data: {}, actions: {},
    fetchImpl: async () => reply([{type: 'text', text: 'Hello, sir.'}], {input_tokens: 1000, output_tokens: 100})});
  const id = u.open({}); u.sessions.get(id).callSid = 'S';
  assert.equal(spoken(await u.turn({base: BASE, key: KEY, id, callSid: 'S', speech: 'hello there my friend', voice: 'Polly.Brian'})), 'Hello, sir.');
  assert.equal(u.budget().over, true); assert.ok(u.budget().spentUsd > 0);
  const next = spoken(await u.turn({base: BASE, key: KEY, id, callSid: 'S', speech: 'how much profit today', voice: 'Polly.Brian'}));
  assert.match(next, /^My thinking budget for today is spent, sir, so I am answering from my own lines until midnight\. /);
  assert.equal(u.sessions.get(id).mode, 'free');
  const id2 = u.open({}); assert.equal(u.sessions.get(id2).mode, 'free', 'a new call starts in free mode too');
  t += 86400e3; const id3 = u.open({}); assert.equal(u.sessions.get(id3).mode, 'ai', 'a new day, a new budget');
  u.stop();
});

test('speech hints: his names, the bot\'s words and the owner\'s guests help the phone hear him', async () => {
  const {u, raw} = call();
  const x = await raw('hello');
  assert.match(x, /<Gather [^>]*hints="Ultron, Jarvis, Decu, Helius, Solana, DIP, FCAT, briefing/);
  u.stop();
});
