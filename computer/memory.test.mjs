import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWhen, whenWords, memoryIntent, createMemory, fromLocal, localParts} from './memory.mjs';

const NY = 'America/New_York';
// Wednesday 2 December 2026, 15:00 in New York (20:00 UTC)
const NOW = Date.UTC(2026, 11, 2, 20, 0);

test('time zones: local wall-clock times round-trip, across daylight saving', () => {
  const t = fromLocal({y: 2026, mo: 12, d: 3, h: 9, mi: 0}, NY);
  assert.equal(new Date(t).toISOString(), '2026-12-03T14:00:00.000Z', '9 am in New York in winter = 14:00 UTC');
  assert.equal(new Date(fromLocal({y: 2026, mo: 7, d: 1, h: 9}, NY)).toISOString(), '2026-07-01T13:00:00.000Z', 'summer time');
  assert.deepEqual(localParts(NOW, NY), {y: 2026, mo: 12, d: 2, h: 15, mi: 0});
});

test('due times in the owner\'s words', () => {
  const at = (s) => { const r = parseWhen(s, NOW, NY); return r.dueAt ? new Date(r.dueAt).toISOString() : null; };
  assert.equal(at('in 20 minutes check the clips'), '2026-12-02T20:20:00.000Z');
  assert.equal(at('in ten minutes'), '2026-12-02T20:10:00.000Z');
  assert.equal(at('in half an hour'), '2026-12-02T20:30:00.000Z');
  assert.equal(at('in two hours'), '2026-12-02T22:00:00.000Z');
  assert.equal(at('in 3 days'), '2026-12-05T20:00:00.000Z');
  assert.equal(at('tomorrow'), '2026-12-03T14:00:00.000Z', 'tomorrow = 9 am local');
  assert.equal(at('tomorrow at 7 pm'), '2026-12-04T00:00:00.000Z');
  assert.equal(at('tomorrow evening'), '2026-12-04T00:00:00.000Z');
  assert.equal(at('tonight'), '2026-12-03T01:00:00.000Z', '8 pm local');
  assert.equal(at('at 5 pm'), '2026-12-02T22:00:00.000Z', 'later today');
  assert.equal(at('at 9 am'), '2026-12-03T14:00:00.000Z', 'already passed today: tomorrow');
  assert.equal(at('at 4'), '2026-12-02T21:00:00.000Z', 'no am/pm: the next 4 o\'clock (4 pm)');
  assert.equal(at('at 17:30'), '2026-12-02T22:30:00.000Z');
  assert.equal(at('buy milk'), null);
  assert.equal(parseWhen('in 20 minutes to check the clips', NOW, NY).rest, 'to check the clips');
});

test('how a due time sounds', () => {
  assert.equal(whenWords(NOW + 20 * 60e3, NOW, NY), 'in 20 minutes');
  assert.equal(whenWords(fromLocal({y: 2026, mo: 12, d: 3, h: 9}, NY), NOW, NY), 'at 9:00 AM tomorrow');
  assert.equal(whenWords(fromLocal({y: 2026, mo: 12, d: 2, h: 22}, NY), NOW, NY), 'at 10:00 PM today');
});

test('what the owner wants from the memory', () => {
  assert.deepEqual(memoryIntent('Remember that the GTA clips go out on Friday', NOW, NY), {kind: 'add', text: 'the GTA clips go out on Friday', dueAt: null});
  const r = memoryIntent('remind me in 20 minutes to check the clips', NOW, NY);
  assert.equal(r.kind, 'add'); assert.equal(r.text, 'check the clips'); assert.equal(r.dueAt, NOW + 20 * 60e3);
  const r2 = memoryIntent('Remind me to call Decu\'s fan club tomorrow at 9 am.', NOW, NY);
  assert.equal(r2.text, "call Decu's fan club"); assert.equal(new Date(r2.dueAt).toISOString(), '2026-12-03T14:00:00.000Z');
  assert.deepEqual(memoryIntent('what do you remember', NOW, NY), {kind: 'list'});
  assert.deepEqual(memoryIntent('any reminders?', NOW, NY), {kind: 'list'});
  assert.deepEqual(memoryIntent('forget the note about the clips', NOW, NY), {kind: 'forget', match: 'the clips'});
  assert.deepEqual(memoryIntent('forget everything', NOW, NY), {kind: 'forget-all'});
  for (const x of ['forget it', 'never mind', 'how much profit today', 'do you remember me', 'remember', 'remind me']) {
    const got = memoryIntent(x, NOW, NY);
    assert.ok(!got || got.kind === 'list', `${x} -> ${JSON.stringify(got)}`);
  }
});

test('the store: add, list newest first, find by words, forget the best match, reminders due once, survives a reload', () => {
  let t = NOW, saved = null;
  const m = createMemory({load: () => [], save: (n) => { saved = JSON.parse(JSON.stringify(n)); }, now: () => t});
  m.add('the GTA clips go out on Friday'); t += 1000;
  const rem = m.add('check the Helius dashboard', {dueAt: NOW + 60e3}); t += 1000;
  m.add('Taylor likes the deep voice');
  assert.deepEqual(m.list().map((n) => n.text), ['Taylor likes the deep voice', 'check the Helius dashboard', 'the GTA clips go out on Friday']);
  assert.deepEqual(m.list({query: 'helius'}).map((n) => n.id), [rem.id]);
  assert.deepEqual(m.due(NOW + 30e3), [], 'not yet');
  assert.deepEqual(m.due(NOW + 61e3).map((n) => n.id), [rem.id]);
  assert.equal(m.markDelivered([rem.id]), 1); assert.deepEqual(m.due(NOW + 61e3), [], 'heard once');
  assert.equal(m.forget('the clips friday').text, 'the GTA clips go out on Friday');
  assert.equal(m.forget('zebra'), null);
  const again = createMemory({load: () => saved, now: () => t});
  assert.equal(again.size(), 2); assert.equal(again.add('new note').id, 4, 'ids keep counting after a reload');
  assert.equal(again.clear(), 3); assert.equal(again.size(), 0);
  assert.equal(m.add('   '), null, 'empty notes are ignored');
});
