// Client-side driver for "search property=value and update".
// The server does the work (POST <base>/___bulk-update): it re-checks each
// document against the filters under its storage lock, keeps value types, and
// makes ONE commit per request. This module just splits the matched paths into
// batches and aggregates the results.

export const BATCH_SIZE = 50;

export function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// filters: { property: value }      every property=value row used to search
// set:     { property: newValue }   rows that carry a replacement
// bulkUpdate(batchPaths, filters, set) -> { updated: string[], skipped: string[] }  (injected: api call)
// onProgress(done, total) is called before the first batch and after each one.
// A failing batch is recorded against its paths and the remaining batches still run.
export async function updateInBatches(paths, filters, set, { bulkUpdate, onProgress, batchSize = BATCH_SIZE }) {
  const result = { updated: [], skipped: [], failed: [] };
  let done = 0;
  onProgress?.(0, paths.length);

  for (const batch of chunk(paths, batchSize)) {
    try {
      const res = await bulkUpdate(batch, filters, set);
      result.updated.push(...(res.updated || []));
      result.skipped.push(...(res.skipped || []));
    } catch (err) {
      const message = err?.message || String(err);
      for (const path of batch) result.failed.push({ path, message });
    }
    done += batch.length;
    onProgress?.(done, paths.length);
  }

  return result;
}
