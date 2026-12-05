import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeData } from '../src/sync.js';

const side = (seq, p, extra = {}) => ({ seq, level: 4, knob: 1, cue: true, p, t: {}, ...extra });
const rec = (status, at, due = null) => ({ status, at, due, seen: 1 });

test('merge keeps both devices; retired stays retired; latest rating wins', () => {
  const a = side(10, { x: rec('retired', 100), y: rec('later', 500, 18) }, { level: 6 });
  const b = side(4, { x: rec('struggled', 900, 7), y: rec('struggled', 200, 7), z: rec('later', 300, 9) }, { level: 3, knob: 3, knobAt: 50, cue: false });
  const m = mergeData(a, b);
  assert.equal(m.p.x.status, 'retired');
  assert.equal(m.p.y.status, 'later');
  assert.equal(m.p.z.status, 'later');
  assert.deepEqual([m.seq, m.level, m.knob, m.cue], [10, 3, 3, false]);
  assert.equal(m.p.y.due, 18);
  assert.equal(m.p.z.due, 15); // 5 problems away on its own device, still 5 away after the merge
});

test('merge is stable: merging the result again changes nothing', () => {
  const a = side(3, { x: rec('later', 10, 12) }, { t: { k: { skill: 0.5, last: 2, seen: ['x'] } } });
  const b = side(8, { y: rec('struggled', 20, 11) });
  const m = mergeData(a, b);
  assert.deepEqual(mergeData(m, m), m);
  assert.deepEqual(mergeData(m, null), m);
});
