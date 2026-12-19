import { WORKER_PORT_HANDOFF, type WorkerPortHandoff } from '@prism/shared';

/** The page's window, `globalThis`, as far as listening for the preload's messages needs it. */
type PageWindow = Pick<Window, 'addEventListener' | 'location' | 'removeEventListener'>;

/**
 * Passes `connect` each port to a library's worker that the preload posts to `page`, with its
 * library session's ID. Returns the function that stops listening.
 *
 * Only a message from `page` itself and its own origin counts, so a frame or another page can't
 * hand the page a port of its own. The preload posts from the same window, in the isolated world
 * Electron keeps it in, so its messages pass.
 */
export function receiveWorkerPorts(
  page: PageWindow,
  connect: (session: string, port: MessagePort) => void,
): () => void {
  const receive = (event: MessageEvent<unknown>) => {
    const [port] = event.ports;
    if (
      event.source === page &&
      event.origin === page.location.origin &&
      event.ports.length === 1 &&
      port &&
      isWorkerPortHandoff(event.data)
    ) {
      connect(event.data.session, port);
    }
  };
  page.addEventListener('message', receive);
  return () => page.removeEventListener('message', receive);
}

/** Whether `data`, which anyone in the page could have posted, is the preload's handoff. */
function isWorkerPortHandoff(data: unknown): data is WorkerPortHandoff {
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const { kind, session } = data as Partial<Record<keyof WorkerPortHandoff, unknown>>;
  return kind === WORKER_PORT_HANDOFF && typeof session === 'string' && session !== '';
}
