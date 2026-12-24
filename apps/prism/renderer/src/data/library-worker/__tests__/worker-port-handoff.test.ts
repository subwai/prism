import { receiveWorkerPorts } from '#data/library-worker/worker-port-handoff';
import { WORKER_PORT_HANDOFF, type WorkerPortHandoff } from '@prism/shared';
import { expect, onTestFinished, test, vi } from 'vitest';

const ORIGIN = 'https://prism.test';
const HANDOFF: WorkerPortHandoff = { kind: WORKER_PORT_HANDOFF, session: 'session' };

/** A minimal window stub backed by `EventTarget`, so message events run synchronously. */
function fakePage(origin = ORIGIN) {
  const target = new EventTarget();
  const page = Object.assign(target, { location: { origin } as Location });
  return page;
}

/** Creates a MessagePort pair and closes both ends when the test finishes. */
function testPort() {
  const { port1, port2 } = new MessageChannel();
  onTestFinished(() => {
    port1.close();
    port2.close();
  });
  return port1;
}

/** Dispatches a synthetic message event on `page`. */
function sendMessage(
  page: EventTarget,
  fields: { data: unknown; origin: string; ports: MessagePort[]; source: unknown },
) {
  const event = Object.assign(new Event('message'), fields);
  page.dispatchEvent(event);
}

test('takes a port the page posts to its own origin, with its session', () => {
  const page = fakePage();
  const connect = vi.fn<(session: string, port: MessagePort) => void>();
  onTestFinished(receiveWorkerPorts(page, connect));

  const port = testPort();
  sendMessage(page, { data: HANDOFF, origin: ORIGIN, ports: [port], source: page });
  expect(connect).toHaveBeenCalledWith('session', port);
});

test('ignores a message that is not the handoff, carries the wrong ports, or has another origin', () => {
  const page = fakePage();
  const connect = vi.fn<(session: string, port: MessagePort) => void>();
  onTestFinished(receiveWorkerPorts(page, connect));

  sendMessage(page, { data: HANDOFF, origin: ORIGIN, ports: [], source: page });
  sendMessage(page, {
    data: { kind: 'other', session: 'session' },
    origin: ORIGIN,
    ports: [testPort()],
    source: page,
  });
  sendMessage(page, {
    data: { kind: WORKER_PORT_HANDOFF, session: 7 },
    origin: ORIGIN,
    ports: [testPort()],
    source: page,
  });
  sendMessage(page, {
    data: { kind: WORKER_PORT_HANDOFF, session: '' },
    origin: ORIGIN,
    ports: [testPort()],
    source: page,
  });
  sendMessage(page, {
    data: HANDOFF,
    origin: ORIGIN,
    ports: [testPort(), testPort()],
    source: page,
  });
  sendMessage(page, {
    data: HANDOFF,
    origin: 'https://other.test',
    ports: [testPort()],
    source: page,
  });
  expect(connect).not.toHaveBeenCalled();
});

test('ignores a port posted from another window, such as a frame in the page', () => {
  const page = fakePage();
  const frameWindow = fakePage();
  const connect = vi.fn<(session: string, port: MessagePort) => void>();
  onTestFinished(receiveWorkerPorts(page, connect));

  sendMessage(page, { data: HANDOFF, origin: ORIGIN, ports: [testPort()], source: frameWindow });
  expect(connect).not.toHaveBeenCalled();
});

test('stops listening after cleanup is called', () => {
  const page = fakePage();
  const connect = vi.fn<(session: string, port: MessagePort) => void>();
  const stop = receiveWorkerPorts(page, connect);
  stop();

  sendMessage(page, { data: HANDOFF, origin: ORIGIN, ports: [testPort()], source: page });
  expect(connect).not.toHaveBeenCalled();
});
