import { FrameTVError } from '#errors';
import { type RawData, WebSocket } from 'ws';

/** The TV's port for encrypted connections. */
const SECURE_PORT = 8002;

/** A message from the TV: what happened, and more about it. */
export interface TVMessage {
  event: string;
  data?: unknown;
}

/** Something waiting for a message. `read` returns what it waited for, or `undefined` to go on. */
interface Waiter {
  read: (message: TVMessage) => unknown;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface TVChannelOptions {
  /** The TV app to talk to, such as `com.samsung.art-app`. */
  app: string;
  /** The name the TV shows its owner when it asks to allow this connection. */
  clientName: string;
  /** What `read` waits for before the channel counts as open; see `Waiter`. */
  isOpen: (message: TVMessage) => boolean;
  /** Where the TV listens, such as `wss://192.168.1.20:8002`. */
  origin: string;
  timeoutMs: number;
  /** The token the TV gave when it allowed Prism; without one, the TV asks its owner. */
  token?: string;
}

/** Where the TV at `address` takes encrypted connections. */
export function secureOrigin(address: string): string {
  return `wss://${address}:${SECURE_PORT}`;
}

function parseMessage(data: RawData): TVMessage | null {
  try {
    const message = JSON.parse(String(data)) as Partial<TVMessage> | null;
    return typeof message?.event === 'string' ? { data: message.data, event: message.event } : null;
  } catch {
    // Not JSON, as an older TV sends pictures: nothing here asks for those.
    return null;
  }
}

/** The error a message from the TV means for a channel being opened, if it means one. */
function openingError({ event }: TVMessage): FrameTVError | null {
  // The TV says "time out" when its owner didn't choose Allow, and for a token it doesn't know.
  return event === 'ms.channel.unauthorized' || event === 'ms.channel.timeOut'
    ? new FrameTVError('not-allowed')
    : null;
}

/** The token in the TV's greeting, which it sends when it has just allowed this connection. */
function tokenIn({ data }: TVMessage): string | undefined {
  const token = (data as { token?: unknown } | undefined)?.token;
  return typeof token === 'string' || typeof token === 'number' ? String(token) : undefined;
}

/** A connection to one of the TV's apps, which sends it messages and waits for its own. */
export class TVChannel {
  readonly #socket: WebSocket;
  readonly #waiters = new Set<Waiter>();
  #newToken: string | undefined;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data) => {
      const message = parseMessage(data);
      if (message) {
        this.#receive(message);
      }
    });
    // An error is always followed by a close.
    socket.on('error', () => null);
    socket.on('close', () => this.#failWaiters());
  }

  /** Connects to the TV, and waits until its app is there to talk to. */
  static async open(options: TVChannelOptions): Promise<TVChannel> {
    const url = new URL(`/api/v2/channels/${options.app}`, options.origin);
    url.searchParams.set('name', Buffer.from(options.clientName).toString('base64'));
    if (options.token) {
      url.searchParams.set('token', options.token);
    }
    // The TV signs its own certificate, so there is none to check it against; see the README.
    const socket = new WebSocket(url, {
      handshakeTimeout: options.timeoutMs,
      rejectUnauthorized: false,
    });
    const channel = new TVChannel(socket);
    try {
      await channel.waitFor((message) => {
        const error = openingError(message);
        if (error) {
          throw error;
        }
        return options.isOpen(message) || undefined;
      }, options.timeoutMs);
      return channel;
    } catch (error) {
      channel.close();
      throw error;
    }
  }

  /** The token the TV gave this connection, if it gave a new one. */
  get newToken(): string | undefined {
    return this.#newToken;
  }

  send(message: object): void {
    this.#socket.send(JSON.stringify(message));
  }

  /**
   * Waits for a message `read` returns something for, and resolves to that. An error `read` throws
   * rejects it, as does the connection closing. It listens from the moment it is called, so ask
   * before sending what the TV answers.
   */
  waitFor<Value>(
    read: (message: TVMessage) => Value | undefined,
    timeoutMs: number,
  ): Promise<Value> {
    const { promise, reject, resolve } = Promise.withResolvers<Value>();
    const waiter: Waiter = { read, reject, resolve: (value) => resolve(value as Value) };
    this.#waiters.add(waiter);
    const timer = setTimeout(() => reject(new FrameTVError('no-answer')), timeoutMs);
    return promise.finally(() => {
      clearTimeout(timer);
      this.#waiters.delete(waiter);
    });
  }

  close(): void {
    this.#socket.close();
  }

  #receive(message: TVMessage): void {
    this.#newToken = tokenIn(message) ?? this.#newToken;
    for (const waiter of this.#waiters) {
      try {
        const value = waiter.read(message);
        if (value !== undefined) {
          waiter.resolve(value);
        }
      } catch (error) {
        waiter.reject(error as Error);
      }
    }
  }

  #failWaiters(): void {
    for (const waiter of this.#waiters) {
      waiter.reject(new FrameTVError('unreachable'));
    }
  }
}
