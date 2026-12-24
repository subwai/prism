import { FrameTVError } from '#errors';
import { type PictureDestination, sendPicture } from '#send-picture';
import { secureOrigin, TVChannel, type TVMessage } from '#tv-channel';
import { randomInt, randomUUID } from 'node:crypto';

const ART_APP = 'com.samsung.art-app';
const OPEN_TIMEOUT_MS = 10_000;
const ANSWER_TIMEOUT_MS = 5000;
/** The TV answers an added picture once it has stored it and made its thumbnail. */
const ADDED_TIMEOUT_MS = 30_000;
/** The codes the TV refuses a picture with when it is out of room, for photos or altogether. */
const STORAGE_FULL_CODES = new Set([-11, -14]);

/** An answer of the TV's art app, whose fields depend on what was asked. */
type ArtAnswer = Record<string, unknown>;

function parseObject(text: string): ArtAnswer | null {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null ? (value as ArtAnswer) : null;
  } catch {
    return null;
  }
}

/**
 * JSON the TV sends as text inside its messages. Some versions of its art app write the quotes in
 * it as HTML does, such as `&#34;`. Those are only turned back when it doesn't parse as it is, as
 * it may hold more JSON as text, whose quotes would then end that text early.
 */
export function parseInnerJSON(text: unknown): ArtAnswer {
  const written = String(text);
  const plain = written.replaceAll('&#34;', '"').replaceAll('&quot;', '"').replaceAll('&amp;', '&');
  return parseObject(written) ?? parseObject(plain) ?? {};
}

/** What the art app says in `message`, or `null` if it is about something else. */
function artAnswer(message: TVMessage): ArtAnswer | null {
  return message.event === 'd2d_service_message' ? parseInnerJSON(message.data) : null;
}

/** The request an answer is to. The art app moved it from `id` to `request_id` in 2022. */
function requestOf(answer: ArtAnswer): unknown {
  return answer.request_id ?? answer.id;
}

function throwIfRefused(answer: ArtAnswer): void {
  if (answer.event === 'error') {
    const code = Number(answer.error_code);
    throw new FrameTVError(STORAGE_FULL_CODES.has(code) ? 'storage-full' : 'refused', {
      cause: new Error(`The TV's art app answered with error ${String(answer.error_code)}.`),
    });
  }
}

/** The time as the TV writes it on a picture, such as `2026:12:24 18:30:00`. */
function pictureDate(date: Date): string {
  return date.toISOString().slice(0, 19).replaceAll('-', ':').replace('T', ' ');
}

export interface ArtModeOptions {
  address: string;
  /** The name the TV shows its owner, the same as when it was allowed. */
  clientName: string;
  /** Where the TV listens, for tests. */
  origin?: string;
  /** What `askPermission` returned for this TV. */
  token: string;
}

/** A connection to a TV's art mode, which shows pictures while the TV is otherwise off. */
export class ArtMode {
  private constructor(
    private readonly channel: TVChannel,
    private readonly address: string,
  ) {}

  static async connect({
    address,
    clientName,
    origin = secureOrigin(address),
    token,
  }: ArtModeOptions): Promise<ArtMode> {
    const channel = await TVChannel.open({
      app: ART_APP,
      clientName,
      isOpen: ({ event }) => event === 'ms.channel.ready',
      origin,
      timeoutMs: OPEN_TIMEOUT_MS,
      token,
    });
    return new ArtMode(channel, address);
  }

  /** Whether the TV shows art now, rather than something someone is watching. */
  async isShowing(): Promise<boolean> {
    const answer = await this.ask({ request: 'get_artmode_status' });
    return answer.value === 'on';
  }

  /** Adds a JPEG to the photos on the TV, without showing it, and returns the TV's ID for it. */
  async addPicture(jpeg: Uint8Array, takenAt = new Date()): Promise<string> {
    const id: string = randomUUID();
    const ready = await this.ask(
      {
        conn_info: { connection_id: randomInt(2 ** 32), d2d_mode: 'socket', id },
        file_size: jpeg.byteLength,
        file_type: 'jpg',
        image_date: pictureDate(takenAt),
        // The picture comes framed as it should show, so the TV adds no mat of its own.
        matte_id: 'none',
        portrait_matte_id: 'none',
        request: 'send_image',
      },
      { event: 'ready_to_use', id },
    );
    // Listened for before sending, as the TV may answer as the last bytes arrive. TVs from 2022 on
    // leave out which request it is for.
    const added = this.waitForAnswer(
      (answer) =>
        answer.event === 'image_added' && [id, undefined].includes(requestOf(answer) as string)
          ? String(answer.content_id)
          : undefined,
      { id, timeoutMs: ADDED_TIMEOUT_MS },
    );
    const [contentId] = await Promise.all([
      added,
      sendPicture(this.address, destinationIn(ready), jpeg),
    ]);
    return contentId;
  }

  /** Shows a picture that is on the TV. */
  async showPicture(contentId: string): Promise<void> {
    await this.askUnanswered({ content_id: contentId, request: 'select_image', show: true });
  }

  /** Deletes pictures from the TV; ones that are gone already don't matter. */
  async deletePictures(contentIds: string[]): Promise<void> {
    await this.askUnanswered({
      content_id_list: contentIds.map((contentId) => ({ content_id: contentId })),
      request: 'delete_image_list',
    });
  }

  close(): void {
    this.channel.close();
  }

  /** Sends the art app a request and waits for its answer, or for the answer that is `event`. */
  private ask(
    request: { request: string } & Record<string, unknown>,
    { event, id = randomUUID() as string }: { event?: string; id?: string } = {},
  ): Promise<ArtAnswer> {
    const answered = this.waitForAnswer(
      (answer) =>
        requestOf(answer) === id && (event === undefined || answer.event === event)
          ? answer
          : undefined,
      { id, timeoutMs: ANSWER_TIMEOUT_MS },
    );
    this.channel.send({
      method: 'ms.channel.emit',
      params: {
        data: JSON.stringify({ ...request, id, request_id: id }),
        event: 'art_app_request',
        to: 'host',
      },
    });
    return answered;
  }

  /** Asks for something that some TVs do without answering, so no answer counts as done. */
  private async askUnanswered(
    request: { request: string } & Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.ask(request);
    } catch (error) {
      if (!(error instanceof FrameTVError && error.kind === 'no-answer')) {
        throw error;
      }
    }
  }

  /** Waits for an answer `read` returns something for; an error about request `id` rejects it. */
  private waitForAnswer<Value>(
    read: (answer: ArtAnswer) => Value | undefined,
    { id, timeoutMs }: { id: string; timeoutMs: number },
  ): Promise<Value> {
    return this.channel.waitFor((message) => {
      const answer = artAnswer(message);
      if (answer && requestOf(answer) === id) {
        throwIfRefused(answer);
      }
      return answer ? read(answer) : undefined;
    }, timeoutMs);
  }
}

/** Where the TV's answer to a request to add a picture says to send it. */
function destinationIn(answer: ArtAnswer): PictureDestination {
  const connection =
    typeof answer.conn_info === 'string'
      ? parseInnerJSON(answer.conn_info)
      : ((answer.conn_info ?? {}) as ArtAnswer);
  return {
    isSecure: String(connection.secured) === 'true',
    key: String(connection.key),
    port: Number(connection.port),
  };
}
