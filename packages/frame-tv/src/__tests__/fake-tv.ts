import { createServer } from 'node:net';
import { onTestFinished } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

/** What the fake TV does differently from a 2022 Frame showing art. */
export interface FakeTVOptions {
  /** The error code it refuses new pictures with. */
  addError?: number;
  /** Whether it leaves requests to show and delete pictures unanswered, as some TVs do. */
  isQuiet?: boolean;
  isShowingArt?: boolean;
  /** The only token it takes. */
  token?: string;
}

interface ArtRequest {
  request: string;
  request_id: string;
  content_id?: string;
  content_id_list?: { content_id: string }[];
}

function listening(server: { once: (event: 'listening', listener: () => void) => unknown }) {
  return new Promise<void>((resolve) => {
    server.once('listening', resolve);
  });
}

function portOf(server: { address: () => unknown }): number {
  return (server.address() as { port: number }).port;
}

/** A TV on this computer that speaks as a Frame does, without encryption, for one test. */
export async function startFakeTV(options: FakeTVOptions = {}) {
  const { addError, isQuiet = false, isShowingArt = true, token = 'token-1' } = options;
  const pictures = new Map<string, Buffer>();
  const received: ArtRequest[] = [];
  const state = { shown: null as string | null };
  let artApp: WebSocket | undefined;

  function answer(fields: object) {
    artApp?.send(JSON.stringify({ data: JSON.stringify(fields), event: 'd2d_service_message' }));
  }

  // Where pictures are sent: a length, a JSON header and the picture, on a connection each.
  const pictureServer = createServer((socket) => {
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      const all = Buffer.concat(chunks);
      const contentId = `MY_F${String(pictures.size + 1).padStart(4, '0')}`;
      pictures.set(contentId, all.subarray(4 + all.readUInt32BE()));
      socket.end();
      // As TVs from 2022 on do, without saying which request it was for.
      answer({ content_id: contentId, event: 'image_added' });
    });
  });
  pictureServer.listen(0, '127.0.0.1');
  await listening(pictureServer);

  function handle(request: ArtRequest) {
    received.push(request);
    const reply = (fields: object) => answer({ request_id: request.request_id, ...fields });
    switch (request.request) {
      case 'get_artmode_status': {
        reply({ event: 'artmode_status', value: isShowingArt ? 'on' : 'off' });
        break;
      }
      case 'send_image': {
        if (addError !== undefined) {
          reply({ error_code: addError, event: 'error' });
          break;
        }
        const connection = { ip: '127.0.0.1', key: 'key-1', port: portOf(pictureServer) };
        reply({
          conn_info: JSON.stringify(connection).replaceAll('"', '&#34;'),
          event: 'ready_to_use',
        });
        break;
      }
      case 'select_image': {
        state.shown = request.content_id ?? null;
        if (!isQuiet) {
          reply({ event: 'image_selected' });
        }
        break;
      }
      case 'delete_image_list': {
        for (const { content_id: contentId } of request.content_id_list ?? []) {
          pictures.delete(contentId);
        }
        if (!isQuiet) {
          reply({ event: 'image_deleted' });
        }
        break;
      }
      default: {
        // As a TV does with a request it doesn't know.
        break;
      }
    }
  }

  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server.on('connection', (socket, request) => {
    const url = new URL(request.url ?? '/', 'ws://tv');
    const send = (message: object) => socket.send(JSON.stringify(message));
    if (url.pathname.endsWith('/samsung.remote.control')) {
      // The owner chooses Allow at once.
      send({ data: { token }, event: 'ms.channel.connect' });
      return;
    }
    if (url.searchParams.get('token') !== token) {
      send({ event: 'ms.channel.timeOut' });
      return;
    }
    artApp = socket;
    send({ data: {}, event: 'ms.channel.connect' });
    send({ event: 'ms.channel.ready' });
    socket.on('message', (data) => {
      const { params } = JSON.parse(String(data)) as { params: { data: string } };
      handle(JSON.parse(params.data) as ArtRequest);
    });
  });
  await listening(server);

  onTestFinished(() => {
    for (const client of server.clients) {
      client.terminate();
    }
    server.close();
    pictureServer.close();
  });
  return { origin: `ws://127.0.0.1:${portOf(server)}`, pictures, received, state, token };
}
