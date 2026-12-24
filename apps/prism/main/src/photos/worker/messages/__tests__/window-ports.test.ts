import { WindowPorts } from '#photos/worker/messages/window-ports';
import { debug, IDLE_ACTIVITY, type PhotoWorkerAPI, type WorkerEvent } from '@prism/shared';
import { expect, test, vi } from 'vitest';

/** A window's port. `sendCall` and `close` stand for what the window does. */
class FakePort {
  readonly postMessage = vi.fn();
  readonly start = vi.fn();
  private readonly listeners = new Map<string, (event: { data: unknown }) => void>();

  on(event: 'close' | 'message', listener: (event: { data: unknown }) => void): void {
    this.listeners.set(event, listener);
  }

  sendCall(data: unknown): void {
    this.listeners.get('message')?.({ data });
  }

  close(): void {
    this.listeners.get('close')?.({ data: null });
  }
}

const EVENT: WorkerEvent = { activity: IDLE_ACTIVITY, kind: 'activity' };

test('sends a window what is under way as it connects, then every event until it closes', () => {
  const ports = new WindowPorts(debug('test:views'));
  const port = new FakePort();
  ports.send(EVENT);
  ports.connect(port, { activity: IDLE_ACTIVITY, backend: {} as PhotoWorkerAPI });
  expect(port.start).toHaveBeenCalledOnce();
  expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(EVENT);
  ports.send(EVENT);
  expect(port.postMessage).toHaveBeenCalledTimes(2);
  port.close();
  ports.send(EVENT);
  expect(port.postMessage).toHaveBeenCalledTimes(2);
});

test('answers only the window that called, and nothing that is not a call', async () => {
  const ports = new WindowPorts(debug('test:views'));
  const [caller, other] = [new FakePort(), new FakePort()];
  for (const port of [caller, other]) {
    ports.connect(port, { activity: IDLE_ACTIVITY, backend: {} as PhotoWorkerAPI });
    port.postMessage.mockClear();
  }
  caller.sendCall('not a call');
  caller.sendCall({ args: [], id: 4, method: 'emptyPrismTrash' });
  await vi.waitFor(() => expect(caller.postMessage).toHaveBeenCalledOnce());
  expect(caller.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ id: 4, kind: 'error' }),
  );
  expect(other.postMessage).not.toHaveBeenCalled();
});
