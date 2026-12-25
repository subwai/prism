import { type CatalogThreadRole, openHost } from '#threads/host';
import { type debug, WorkerClient, type WorkerRequest } from '@prism/shared';
import { openWorkerChannel, type WorkerChannel } from '@prism/shared/worker-thread';
import { Worker } from 'node:worker_threads';

export type Channel = WorkerChannel;

/**
 * Starts a host of the catalog, as `role` says, which answers through `receive` and calls
 * `onExit` if its thread fails or stops unexpectedly.
 */
export type Connect = (
  role: CatalogThreadRole,
  receive: (message: unknown) => void,
  onExit?: (reason: string) => void,
) => Channel;

/**
 * Starts a host of `role` with `connect` and wires a `WorkerClient` to it so requests go to the
 * channel, answers reach `receive`, and an unexpected exit closes the client.
 */
export function connectClient<API extends { [Method in keyof API]: (...args: never[]) => unknown }>(
  connect: Connect,
  role: CatalogThreadRole,
  receive: (client: WorkerClient<API>, message: unknown) => void,
  log?: ReturnType<typeof debug>,
): { channel: Channel; client: WorkerClient<API> } {
  const opened: { channel?: Channel } = {};
  const client = new WorkerClient<API>((request) => opened.channel?.post(request), log);
  const channel = connect(
    role,
    (message) => receive(client, message),
    (reason) => client.close(reason),
  );
  opened.channel = channel;
  return { channel, client };
}

/**
 * A host of the catalog on this thread, answering each call after the current task, as tests
 * run it: they run the sources as they are rather than bundled, which a thread cannot.
 */
export function inProcessHost(
  role: CatalogThreadRole,
  receive: (message: unknown) => void,
): Channel {
  const host = openHost(role, (event) => receive({ event, kind: 'event' }), inProcessHost);
  return {
    close: () => host.close(),
    post(request) {
      queueMicrotask(() => {
        host.serve(request).then(receive);
      });
    },
  };
}

/** A host of the catalog on a thread of its own, which runs the script `entry`. */
export function threadHost(entry: string): Connect {
  return (role, receive, onExit) =>
    openWorkerChannel(new Worker(entry, { workerData: role }), {
      onMessage: receive,
      onUnexpectedExit: (reason) => onExit?.(reason),
    });
}

/**
 * A channel that holds what is posted to it until `opening` settles with the channel to send it
 * on, or with `null` to drop it, as for a host that never started.
 */
export function openedLater(opening: Promise<Channel | null>): Channel {
  const held: WorkerRequest[] = [];
  let opened: Channel | null | undefined;
  opening.then((channel) => {
    opened = channel;
    if (!channel) {
      held.length = 0;
      return;
    }
    for (const request of held.splice(0)) {
      try {
        channel.post(request);
      } catch {
        // The channel stopped before this held request went out; its exit handler already failed
        // the waiting calls.
        break;
      }
    }
  });
  return {
    close: async () => {
      await (await opening)?.close();
    },
    post(request) {
      if (opened === undefined) {
        held.push(request);
      } else {
        opened?.post(request);
      }
    },
  };
}
