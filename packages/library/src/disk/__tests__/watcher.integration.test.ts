import { createShareCheck, Share } from '#disk/share/share';
import { type PathChanges, watchFolder } from '#disk/watcher';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

// The system's own watch of a real folder, with the share's real checks. The rules of what is
// reported, and when, are unit tests in `watcher.test.ts`, with a fake watch.

/**
 * Watches a new temporary folder, holding a `Trips` folder, with the share's checks running as
 * the worker runs them, and returns what it reports.
 */
async function watched() {
  const created = await mkdtemp(path.join(tmpdir(), 'photo-watch-'));
  // Events name paths under the real location, which on macOS is past a symlink.
  const root = await realpath(created);
  const controller = new AbortController();
  onTestFinished(async () => {
    controller.abort();
    await rm(root, { force: true, recursive: true });
  });
  await mkdir(path.join(root, 'Trips'));
  const reports: PathChanges[] = [];
  const share = new Share(createShareCheck(root));
  share.watch(controller.signal, 50).catch(() => null);
  watchFolder({
    report: (changes) => reports.push(changes),
    root,
    share,
    signal: controller.signal,
  });
  // Watching starts asynchronously on some platforms.
  await new Promise((resolve) => {
    setTimeout(resolve, 200);
  });
  return { reports, root };
}

test('the system reports changes in nested folders by entry and parent', async () => {
  const { reports, root } = await watched();
  await writeFile(path.join(root, 'Trips', 'a.jpg'), '');
  await writeFile(path.join(root, 'Trips', 'b.jpg'), '');
  await vi.waitFor(
    () => {
      const changed = reports.flatMap((report) => report.changed);
      expect(changed).toContainEqual({ id: 'Trips/a.jpg', parentId: 'Trips' });
      expect(changed).toContainEqual({ id: 'Trips/b.jpg', parentId: 'Trips' });
    },
    { timeout: 5000 },
  );
});

test('a folder that takes the watched one’s place is watched, as a remounted share is', async () => {
  const { reports, root } = await watched();
  const moved = `${root}-unmounted`;
  onTestFinished(() => rm(moved, { force: true, recursive: true }));
  await rename(root, moved);
  await mkdir(root);
  await vi.waitFor(() => expect(reports.some((report) => report.everything)).toBe(true), {
    timeout: 8000,
  });
  await writeFile(path.join(root, 'photo.jpg'), '');
  await vi.waitFor(
    () =>
      expect(reports.flatMap((report) => report.changed.map((change) => change.id))).toContain(
        'photo.jpg',
      ),
    { timeout: 5000 },
  );
}, 15_000);
