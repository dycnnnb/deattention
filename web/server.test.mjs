import assert from 'node:assert/strict';
import test from 'node:test';
import { byteRange } from './server.mjs';

test('accepts bounded, open-ended and suffix video ranges', () => {
  assert.deepEqual(byteRange('bytes=1-7', 20), { start: 1, end: 7 });
  assert.deepEqual(byteRange('bytes=1-100', 20), { start: 1, end: 19 });
  assert.deepEqual(byteRange('bytes=17-', 20), { start: 17, end: 19 });
  assert.deepEqual(byteRange('bytes=-4', 20), { start: 16, end: 19 });
});

test('rejects invalid and unsatisfiable ranges', () => {
  for (const header of ['bytes=20-', 'bytes=9-4', 'bytes=-0', 'bytes=-', 'bytes=1-2,4-6', 'items=1-2']) {
    assert.equal(byteRange(header, 20), null, header);
  }
});
