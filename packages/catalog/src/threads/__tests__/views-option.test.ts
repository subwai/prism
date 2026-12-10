import { entry, spec } from '#__tests__/fixtures';
import { prepareHostCatalog } from '#database/photo-index/open';
import { type Connect, inProcessHost } from '#threads/channels';
import { Catalog } from '#threads/client';
import type { HostRole } from '#threads/host';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function standaloneFiles() {
  const directory = await mkdtemp(path.join(tmpdir(), 'views-opt-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  const prepared = prepareHostCatalog(path.join(directory, 'host.db'));
  if (prepared.kind !== 'ready') {
    throw new Error('Expected ready catalog.');
  }
  return prepared.files;
}

test('Catalog with views: false never spawns a views host while supporting reads and writes', async () => {
  const files = await standaloneFiles();
  const roles: HostRole['role'][] = [];
  const trackingConnect: Connect = (role, receive) => {
    roles.push(role.role);
    return inProcessHost(role, receive);
  };

  const catalog = new Catalog(files, '/', trackingConnect, { views: false });
  onTestFinished(() => catalog.close());

  catalog.write({ entries: [entry('Trips'), entry('Trips/a.jpg')], kind: 'list' });
  await catalog.committed();

  expect(await catalog.call('entryAt', 'Trips/a.jpg')).toMatchObject({ id: 'Trips/a.jpg' });
  const meta = await catalog.call('catalogMeta');
  expect(meta?.changeNumber).toBeGreaterThan(0);

  // Only writer and reader were started; no views host was created.
  expect(roles).toEqual(['writer', 'reader']);

  // View operations fail clearly when views are disabled.
  await expect(catalog.call('openView', 'v1', spec())).rejects.toThrow(/Views are disabled/u);
});

test('Catalog with default views: true still opens views normally', async () => {
  const files = await standaloneFiles();
  const catalog = Catalog.inProcess(files, '/');
  onTestFinished(() => catalog.close());

  catalog.write({ entries: [entry('a.jpg'), entry('b.jpg')], kind: 'list' });
  await catalog.committed();

  const view = await catalog.call('openView', 'v1', spec());
  expect(view.count).toBe(2);
  await catalog.call('closeView', 'v1');
});
