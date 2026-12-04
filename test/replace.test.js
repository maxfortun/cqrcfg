import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunk, updateInBatches, BATCH_SIZE } from '../ui/src/replace.js';

test('batch size is 50', () => {
  assert.equal(BATCH_SIZE, 50);
});

test('chunk splits into batches', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 2), []);
});

test('updateInBatches sends one request per batch and aggregates results', async () => {
  const paths = Array.from({ length: 120 }, (_, i) => `/config/p/${i}`);
  const calls = [];
  const progress = [];
  const result = await updateInBatches(paths, { a: '1' }, { a: '2' }, {
    bulkUpdate: async (batch, filters, set) => {
      calls.push({ size: batch.length, filters, set });
      return { updated: batch.slice(1), skipped: batch.slice(0, 1) };
    },
    onProgress: (done, total) => progress.push([done, total]),
  });
  assert.deepEqual(calls.map((c) => c.size), [50, 50, 20]);
  assert.deepEqual(calls[0].filters, { a: '1' });
  assert.deepEqual(calls[0].set, { a: '2' });
  assert.equal(result.updated.length, 117);
  assert.equal(result.skipped.length, 3);
  assert.deepEqual(progress, [[0, 120], [50, 120], [100, 120], [120, 120]]);
});

test('a failing batch is recorded and later batches still run', async () => {
  const paths = ['/config/a', '/config/b', '/config/c'];
  let n = 0;
  const result = await updateInBatches(paths, { a: '1' }, { a: '2' }, {
    batchSize: 2,
    bulkUpdate: async (batch) => {
      if (n++ === 0) throw new Error('Forbidden');
      return { updated: batch, skipped: [] };
    },
  });
  assert.deepEqual(result.failed, [
    { path: '/config/a', message: 'Forbidden' },
    { path: '/config/b', message: 'Forbidden' },
  ]);
  assert.deepEqual(result.updated, ['/config/c']);
});
