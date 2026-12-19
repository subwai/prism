import { receiveWorkerPorts } from '#data/library-worker/worker-port-handoff';
import { WORKER_PORT_HANDOFF, type WorkerPortHandoff } from '@prism/shared';
import { expect, onTestFinished, test, vi } from 'vitest';

// In Chromium, as the page receives the port: whether a message counts depends on who posted it.

/** Listens for ports on this page, as the app does, and returns what it was handed. */
function listen() {
  const connect = vi.fn<(session: string, port: MessagePort) => void>();
  onTestFinished(receiveWorkerPorts(globalThis, connect));
  return connect;
}

const HANDOFF: WorkerPortHandoff = { kind: WORKER_PORT_HANDOFF, session: 'session' };

/** Waits a moment for messages posted meanwhile to arrive. */
function settle() {
  return new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
}

test('takes a port the page posts to its own origin, with its session', async () => {
  const connect = listen();
  const { port1 } = new MessageChannel();
  window.postMessage(HANDOFF, location.origin, [port1]);
  await vi.waitFor(() => expect(connect).toHaveBeenCalledWith('session', expect.any(MessagePort)));
});

test('ignores a message that is not the handoff, or carries no port', async () => {
  const connect = listen();
  window.postMessage(HANDOFF, location.origin);
  window.postMessage({ kind: 'other', session: 'session' }, location.origin, [
    new MessageChannel().port1,
  ]);
  window.postMessage({ kind: WORKER_PORT_HANDOFF, session: 7 }, location.origin, [
    new MessageChannel().port1,
  ]);
  window.postMessage(HANDOFF, location.origin, [
    new MessageChannel().port1,
    new MessageChannel().port1,
  ]);
  await settle();
  expect(connect).not.toHaveBeenCalled();
});

test('ignores a port that a frame in the page posts', async () => {
  const connect = listen();
  const frame = document.createElement('iframe');
  document.body.append(frame);
  onTestFinished(() => frame.remove());
  const frameWindow = frame.contentWindow as (Window & typeof globalThis) | null;
  if (!frameWindow) {
    throw new Error('The frame did not load.');
  }
  const posted = new Promise((resolve) => {
    addEventListener('message', (event) => event.source === frameWindow && resolve(true));
  });
  // Code of the frame's own posts to its parent, as a page shown in one could try to.
  const post = new frameWindow.Function(
    'handoff',
    "parent.postMessage(handoff, '*', [new MessageChannel().port1]);",
  );
  post(HANDOFF);
  await expect(posted).resolves.toBe(true);
  await settle();
  expect(connect).not.toHaveBeenCalled();
});
