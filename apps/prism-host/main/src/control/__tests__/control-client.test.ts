import {
  ControlEventStream,
  type HostControlApiError,
  HostControlClient,
} from '#control/control-client';
import { makeStatus } from '#supervisor/__tests__/status-fixture';
import {
  type ControlFileInfo,
  HOST_CONTROL_PATHS,
  type HostControlEvent,
} from '@prism/host-service/control';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

const TEST_TOKEN = 'a'.repeat(64);

interface StubServer {
  close: () => Promise<void>;
  connection: ControlFileInfo;
}

const openServers: StubServer[] = [];

afterEach(async () => {
  for (const server of openServers.splice(0)) {
    await server.close();
  }
});

async function startStubServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  token = TEST_TOKEN,
): Promise<StubServer> {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('end', () => {
      handler(req, res, Buffer.concat(chunks).toString('utf8'));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  const stub: StubServer = {
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
    connection: { pid: process.pid, port, startedAtMs: 1000, token },
  };
  openServers.push(stub);
  return stub;
}

describe('HostControlClient', () => {
  it('sends bearer authentication, decodes JSON responses, and maps non-2xx responses to HostControlApiError', async () => {
    const received: { auth: string | undefined; body: string; method: string; path: string }[] = [];

    const stub = await startStubServer((req, res, body) => {
      const auth = req.headers.authorization;
      received.push({ auth, body, method: req.method ?? '', path: req.url ?? '' });
      if (auth !== `Bearer ${TEST_TOKEN}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid control token.' }));
        return;
      }

      if (req.method === 'GET' && req.url === HOST_CONTROL_PATHS.status) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(makeStatus({ name: 'Stub Host' })));
        return;
      }
      if (req.method === 'GET' && req.url === HOST_CONTROL_PATHS.logs) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            entries: [{ category: 'server', id: 1, level: 'info', message: 'Ready', timeMs: 10 }],
          }),
        );
        return;
      }
      if (req.method === 'PUT' && req.url === HOST_CONTROL_PATHS.settings) {
        const parsed = JSON.parse(body) as { name?: string; port?: number };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            restartRequired: parsed.port !== undefined,
            settings: { ...makeStatus().settings, ...parsed },
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === HOST_CONTROL_PATHS.shutdown) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ shuttingDown: true }));
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    const wrongToken = new HostControlClient({ ...stub.connection, token: '0'.repeat(64) });
    await expect(wrongToken.getStatus()).rejects.toMatchObject({
      message: 'Invalid control token.',
      name: 'HostControlApiError',
      status: 401,
    } satisfies Partial<HostControlApiError>);

    const client = new HostControlClient(stub.connection);
    const status = await client.getStatus();
    expect(status.name).toBe('Stub Host');

    const logs = await client.getLogs();
    expect(logs.map((entry) => entry.message)).toEqual(['Ready']);

    const updated = await client.updateSettings({ name: 'Renamed', port: 9443 });
    expect(updated.restartRequired).toBe(true);
    expect(updated.settings.name).toBe('Renamed');

    expect(await client.requestShutdown()).toEqual({ shuttingDown: true });
    expect(received.at(-1)).toMatchObject({
      auth: `Bearer ${TEST_TOKEN}`,
      method: 'POST',
      path: HOST_CONTROL_PATHS.shutdown,
    });
  });

  it('rejects malformed JSON bodies from the control server', async () => {
    const stub = await startStubServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('not json');
    });

    const client = new HostControlClient(stub.connection);
    await expect(client.getStatus()).rejects.toThrow('Invalid JSON from control API');
  });
});

describe('ControlEventStream', () => {
  it('parses chunked NDJSON events, skips malformed lines, and reconnects after the server moves ports', async () => {
    let activeStreamResponse: ServerResponse | null = null;
    const firstConnected = Promise.withResolvers<null>();
    const firstServer = await startStubServer((req, res) => {
      if (req.url !== HOST_CONTROL_PATHS.events) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      activeStreamResponse = res;
      const statusEvent: HostControlEvent = { kind: 'status', status: makeStatus({ name: 'One' }) };
      const line = `${JSON.stringify(statusEvent)}\n`;
      // Split across two chunks and include a malformed line to verify buffering and resilience.
      res.write(line.slice(0, 12));
      res.write(`${line.slice(12)}not-valid-json\n`);
      firstConnected.resolve(null);
    });

    let currentConnection: ControlFileInfo | null = firstServer.connection;
    const events: HostControlEvent[] = [];
    const gotFirstStatus = Promise.withResolvers<null>();
    const gotDisconnected = Promise.withResolvers<null>();
    const gotSecondLog = Promise.withResolvers<null>();

    const stream = new ControlEventStream({
      getConnection: () => currentConnection,
      initialRetryDelayMs: 5,
      maxRetryDelayMs: 10,
      onDisconnected: () => {
        gotDisconnected.resolve(null);
      },
      onEvent: (event) => {
        events.push(event);
        if (event.kind === 'status' && event.status.name === 'One') {
          gotFirstStatus.resolve(null);
        }
        if (event.kind === 'log' && event.entry.message === 'after restart') {
          gotSecondLog.resolve(null);
        }
      },
    });

    try {
      stream.start();
      await Promise.all([firstConnected.promise, gotFirstStatus.promise]);

      const secondServer = await startStubServer((req, res) => {
        if (req.url !== HOST_CONTROL_PATHS.events) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const logEvent: HostControlEvent = {
          entry: {
            category: 'server',
            id: 2,
            level: 'info',
            message: 'after restart',
            timeMs: 2000,
          },
          kind: 'log',
        };
        res.write(`${JSON.stringify(logEvent)}\n`);
      });

      currentConnection = secondServer.connection;
      (activeStreamResponse as ServerResponse | null)?.end();
      await firstServer.close();
      await gotDisconnected.promise;
      await gotSecondLog.promise;

      expect(events.map((event) => event.kind)).toEqual(['status', 'log']);
    } finally {
      stream.stop();
    }
  });
});
