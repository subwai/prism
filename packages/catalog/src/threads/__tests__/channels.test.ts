import { entry, LIBRARY_ROOT, spec } from '#__tests__/fixtures';
import { catalogFiles } from '#threads/__tests__/client-fixtures';
import { type Channel, type Connect, inProcessHost, openedLater } from '#threads/channels';
import { Catalog } from '#threads/client';
import { type CatalogThreadRole, openHost } from '#threads/host';
import {
  openWorkerChannel,
  type ThreadWorker,
  type WorkerThreadMessage,
} from '@prism/shared/worker-thread';
import { EventEmitter } from 'node:events';
import { expect, onTestFinished, test, vi } from 'vitest';

// oxlint-disable-next-line unicorn/prefer-event-target -- Node's Worker extends EventEmitter.
class FakeCatalogWorker extends EventEmitter implements ThreadWorker {
  terminated = 0;
  private holdCalls = false;
  private readonly host;

  constructor(role: CatalogThreadRole, connect: Connect) {
    super();
    this.host = openHost(role, (event) => this.emit('message', { event, kind: 'event' }), connect);
  }

  holdIncomingCalls(): void {
    this.holdCalls = true;
  }

  crash(error: Error): void {
    this.host.close().catch(() => null);
    this.emit('error', error);
    this.emit('exit', 1);
  }

  exitEarly(code = 1): void {
    this.host.close().catch(() => null);
    this.emit('exit', code);
  }

  postMessage(message: WorkerThreadMessage): void {
    if (message.kind === 'close') {
      this.host.close().finally(() => this.emit('exit', 0));
      return;
    }
    if (!this.holdCalls) {
      queueMicrotask(() => {
        this.host.serve(message.request).then((response) => this.emit('message', response));
      });
    }
  }

  terminate(): Promise<number> {
    this.terminated += 1;
    this.host.close().finally(() => this.emit('exit', 1));
    return Promise.resolve(1);
  }
}

async function openFakeCatalog() {
  const workers = new Map<CatalogThreadRole['role'], FakeCatalogWorker>();
  const connect: Connect = (role, receive, onExit) => {
    const worker = new FakeCatalogWorker(role, connect);
    workers.set(role.role, worker);
    return openWorkerChannel(worker, {
      onMessage: receive,
      onUnexpectedExit: (reason) => onExit?.(reason),
    });
  };
  const catalog = new Catalog(catalogFiles(), LIBRARY_ROOT, connect);
  onTestFinished(() => catalog.close());
  await catalog.call('entryAt', 'missing.jpg');
  return { catalog, workers };
}

test('when the writer thread crashes, pending calls reject, writes report failure, and close() resolves', async () => {
  const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {
    // Expected warning when the writer thread crashes mid-write.
  });
  onTestFinished(() => warn.mockRestore());

  const { catalog, workers } = await openFakeCatalog();
  const writer = workers.get('writer');
  expect(writer).toBeDefined();

  const failedWrites: unknown[] = [];
  catalog.onWriteFailed((writes) => failedWrites.push(...writes));

  writer?.holdIncomingCalls();
  catalog.write({ entries: [entry('a.jpg')], kind: 'list' });
  const committed = catalog.committed();
  const pendingCall = catalog.call('rate', 'a.jpg', 4);

  writer?.crash(new Error('disk I/O failure'));

  await expect(pendingCall).rejects.toThrow('The worker thread failed: disk I/O failure');
  await committed;
  expect(failedWrites).toHaveLength(1);
  await catalog.close();
});

test('when the reader thread exits early, pending reads reject and close() resolves immediately', async () => {
  const { catalog, workers } = await openFakeCatalog();
  const reader = workers.get('reader');
  expect(reader).toBeDefined();

  reader?.holdIncomingCalls();
  const pendingRead = catalog.call('entryAt', 'a.jpg');
  reader?.exitEarly(1);

  await expect(pendingRead).rejects.toThrow('The worker thread exited with code 1.');
  await catalog.close();
});

test('when the views thread crashes, pending view calls reject and close() finishes cleanly', async () => {
  const { catalog, workers } = await openFakeCatalog();
  const views = workers.get('views');
  expect(views).toBeDefined();

  views?.holdIncomingCalls();
  const openingView = catalog.call('openView', 'v1', spec());
  views?.crash(new Error('views thread died'));

  await expect(openingView).rejects.toThrow('The worker thread failed: views thread died');
  await catalog.close();
});

test('openedLater drops held requests cleanly if the opened channel throws on post', async () => {
  const deferred = Promise.withResolvers<Channel | null>();
  const channel = openedLater(deferred.promise);
  channel.post({ args: [], id: 0, method: 'entryAt' });
  channel.post({ args: [], id: 1, method: 'entryAt' });

  let posts = 0;
  let closed = false;
  deferred.resolve({
    close() {
      closed = true;
      return Promise.resolve();
    },
    post() {
      posts += 1;
      throw new Error('The worker thread exited unexpectedly.');
    },
  });

  await channel.close();
  expect(posts).toBe(1);
  expect(closed).toBe(true);
});

test('inProcessHost still serves requests and closes cleanly', async () => {
  const catalog = new Catalog(catalogFiles(), LIBRARY_ROOT, inProcessHost);
  catalog.write({ entries: [entry('a.jpg')], kind: 'list' });
  await catalog.committed();
  expect(await catalog.call('entryAt', 'a.jpg')).toMatchObject({ id: 'a.jpg' });
  await catalog.close();
});
