import { outboxFileBeside } from '#database/outbox/open';
import { prepareHostCatalog } from '#database/photo-index/open';
import { Catalog } from '#threads/client';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'vitest';

test('probe: where a fresh host catalog spends its time', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'probe-'));
  const times: Record<string, number[]> = { copy: [], migrate: [], open: [], prepareCopy: [] };
  const template = path.join(dir, 'template.db');
  prepareHostCatalog(template);
  for (let i = 0; i < 20; i += 1) {
    const file = path.join(dir, `fresh-${i}.db`);
    let start = performance.now();
    const prepared = prepareHostCatalog(file);
    times.migrate?.push(performance.now() - start);
    start = performance.now();
    const catalog = Catalog.inProcess({ ...prepared.files, outbox: { file: outboxFileBeside(file) } }, '/');
    await catalog.call('catalogMeta');
    await catalog.close();
    times.open?.push(performance.now() - start);
    const copy = path.join(dir, `copy-${i}.db`);
    start = performance.now();
    copyFileSync(template, copy);
    times.copy?.push(performance.now() - start);
    start = performance.now();
    prepareHostCatalog(copy);
    times.prepareCopy?.push(performance.now() - start);
  }
  const averages = Object.entries(times).map(([key, list]) => [key, (list.reduce((a, b) => a + b, 0) / list.length).toFixed(1)]);
  process.stderr.write(`PROBE ${JSON.stringify(Object.fromEntries(averages))}\n`);
  rmSync(dir, { force: true, recursive: true });
});
