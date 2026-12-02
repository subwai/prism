import { errorMessage } from '#errors';
import type { Debugger } from 'obug';

// Calls between threads or processes that talk by sending messages, such as the window and the
// library's worker over a message port: what is often called RPC, a remote procedure call. One
// side calls with a `WorkerClient`; the other answers with `serve`.

/** A call to a method in another thread or process, which answers it with `serve`. */
export interface WorkerRequest {
  /** Matches the response to its call. */
  id: number;
  method: string;
  args: unknown[];
}
/** What a call returned, or the message of what it threw. */
export type WorkerResponse =
  | { kind: 'value'; id: number; value: unknown }
  | { kind: 'error'; id: number; error: string };

/**
 * Calls the method of `api` that `request` names, and returns the response a `WorkerClient` on
 * the other side waits for: what the method returned, once settled, or what it threw.
 * `allowed`, if given, limits which methods the caller may use. The method starts at once, so
 * requests start in the order they arrive.
 */
export async function serve(
  api: object,
  request: WorkerRequest,
  allowed?: ReadonlySet<string>,
): Promise<WorkerResponse> {
  try {
    const method: unknown = Reflect.get(api, request.method);
    if ((allowed && !allowed.has(request.method)) || typeof method !== 'function') {
      throw new Error(`${request.method} cannot be called here.`);
    }
    // Calls the method with `api` as its `this`, as `api[request.method](...args)` would.
    return { id: request.id, kind: 'value', value: await Reflect.apply(method, api, request.args) };
  } catch (error) {
    return { error: errorMessage(error), id: request.id, kind: 'error' };
  }
}

/** A `WorkerClient` can only call methods, so every member of its API must be one. */
type Methods<API> = { [Method in keyof API]: (...args: never[]) => unknown };

/**
 * Calls methods in another thread or process by sending messages, and matches each response to
 * its call. The other side answers with `serve`.
 */
export class WorkerClient<API extends Methods<API>> {
  private nextId = 0;
  /** Why the client was closed, which every later call fails with; `null` while it is open. */
  private closedReason: string | null = null;
  /** The calls still waiting for their responses, by ID. */
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  /**
   * `post` sends a request. Pass each response to `receive`. `log`, when turned on, logs each
   * call with its arguments and how long its answer took, including time spent waiting.
   */
  constructor(
    private readonly post: (request: WorkerRequest) => void,
    private readonly log?: Debugger,
  ) {}

  call<Method extends keyof API & string>(
    method: Method,
    ...args: Parameters<API[Method]>
  ): Promise<Awaited<ReturnType<API[Method]>>> {
    if (this.closedReason !== null) {
      return Promise.reject(new Error(this.closedReason));
    }
    const id = this.nextId;
    this.nextId += 1;
    const response = Promise.withResolvers<Awaited<ReturnType<API[Method]>>>();
    this.pending.set(id, {
      reject: response.reject,
      resolve: (value) => response.resolve(value as Awaited<ReturnType<API[Method]>>),
    });
    try {
      this.post({ args, id, method });
    } catch (error) {
      this.pending.delete(id);
      response.reject(error);
    }
    const { log } = this;
    if (!log?.enabled) {
      return response.promise;
    }
    const start = Date.now();
    const took = () => Date.now() - start;
    return response.promise.then(
      (value) => {
        log('%s %o %dms', method, args, took());
        return value;
      },
      (error: unknown) => {
        log('%s %o failed after %dms: %s', method, args, took(), String(error));
        throw error;
      },
    );
  }

  /** Settles the call that `response` answers. */
  receive(response: WorkerResponse): void {
    const pending = this.pending.get(response.id);
    this.pending.delete(response.id);
    switch (response.kind) {
      case 'value': {
        pending?.resolve(response.value);
        break;
      }
      case 'error': {
        pending?.reject(new Error(response.error));
        break;
      }
      // No default
    }
  }

  /** Fails the calls still waiting, and every later one, with `reason`. */
  close(reason: string): void {
    this.closedReason = reason;
    for (const pending of this.pending.values()) {
      pending.reject(new Error(reason));
    }
    this.pending.clear();
  }
}
