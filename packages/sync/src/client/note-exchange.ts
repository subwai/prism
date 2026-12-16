import type { SignedNote } from '#notes/signed-note';
import { PRISM_HEADERS } from '#protocol/headers';
import {
  MAX_NOTES_PER_REQUEST,
  MAX_NOTES_REQUEST_BYTES,
  NOTE_API_PATHS,
  type NoteReceipt,
  type NoteResult,
  NoteResultsResponseSchema,
  type NoteWait,
  SendNotesResponseSchema,
} from '#protocol/notes';
import { HOST_API_VERSION } from '#protocol/versions';
import type { SyncTransportClient } from '#transport/types';

// How a device hands its outbox to the primary host and learns what became of its notes, in the
// steps `protocol/notes.ts` describes. The outbox itself lives with the device; these functions
// only talk to the host and tell the outbox what it said.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** Room left in a request for the envelope around its notes, in bytes. */
const ENVELOPE_BYTES = 1024;

/** A note in the device's outbox, as it is sent. */
export interface NoteToSend {
  sequence: number;
  signedNote: SignedNote;
}

/** What the exchange needs of the device's outbox. */
export interface ExchangeOutbox {
  /** Up to `limit` unconfirmed notes numbered after `afterSequence`, oldest first. */
  notesToSend: (options: { afterSequence: number; limit: number }) => Promise<NoteToSend[]>;
  /** The sequence number up to which the outbox holds the host's results. */
  noteResultsThrough: () => Promise<number>;
  /** Records results, in order with no gaps; returns the local files no longer needed. */
  recordNoteResults: (results: NoteResult[]) => Promise<string[]>;
}

/** One exchange's options; `sentThrough` is where the last exchange on this connection stopped. */
export interface NoteExchangeOptions {
  client: SyncTransportClient;
  outbox: ExchangeOutbox;
  /** The last sequence number this connection has sent already, so it isn't sent twice. */
  sentThrough: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** What an exchange found. */
export interface NoteExchange {
  /** The last sequence number the host has kept so far; pass it to the next exchange. */
  sentThrough: number;
  /** The first note the host refused, if it refused one; nothing after it was sent. */
  refused: Extract<NoteReceipt, { kind: 'refused' }> | null;
  /** Why the device's next note isn't applied yet. */
  waiting: NoteWait;
  /** How many results this exchange recorded. */
  resultCount: number;
  /** Files waiting on the device that the results made unneeded, for it to delete. */
  unneededFiles: string[];
}

/** The longest run of `notes` from the start that fits one request. */
function takeRequest(notes: NoteToSend[]): NoteToSend[] {
  let bytes = ENVELOPE_BYTES;
  const batch: NoteToSend[] = [];
  for (const note of notes) {
    const { noteJson, signature, signerKey } = note.signedNote;
    bytes += noteJson.length + signature.length + signerKey.length + ENVELOPE_BYTES;
    // A note too large to share a request still goes, on its own.
    if (batch.length > 0 && bytes > MAX_NOTES_REQUEST_BYTES) {
      break;
    }
    batch.push(note);
  }
  return batch;
}

/**
 * Sends the outbox's notes after `sentThrough`, in order, until the host has them all or refuses
 * one. Returns the last sequence number it kept, and the refusal if there was one.
 */
async function sendNotes(
  options: NoteExchangeOptions,
): Promise<Pick<NoteExchange, 'refused' | 'sentThrough'>> {
  const { client, outbox, signal, timeoutMs } = options;
  let { sentThrough } = options;
  for (;;) {
    const waiting = await outbox.notesToSend({
      afterSequence: sentThrough,
      limit: MAX_NOTES_PER_REQUEST,
    });
    const batch = takeRequest(waiting);
    if (batch.length === 0) {
      return { refused: null, sentThrough };
    }
    const { body } = await client.requestJson({
      body: { notes: batch.map(({ signedNote }) => signedNote) },
      headers: API_VERSION_HEADERS,
      maxResponseBytes: MAX_NOTES_REQUEST_BYTES,
      method: 'POST',
      path: NOTE_API_PATHS.notes,
      schema: SendNotesResponseSchema,
      signal,
      timeoutMs,
    });
    for (const [index, receipt] of body.receipts.entries()) {
      if (receipt.kind === 'refused') {
        return { refused: receipt, sentThrough };
      }
      sentThrough = batch[index]?.sequence ?? sentThrough;
    }
  }
}

/**
 * Asks for the results after those the outbox holds, and records them, until there are no more.
 * Returns why the next note waits, as the last answer said.
 */
async function collectResults(
  options: NoteExchangeOptions,
): Promise<Pick<NoteExchange, 'resultCount' | 'unneededFiles' | 'waiting'>> {
  const { client, outbox, signal, timeoutMs } = options;
  let resultCount = 0;
  const unneededFiles: string[] = [];
  for (;;) {
    const afterSequence = await outbox.noteResultsThrough();
    const { body } = await client.requestJson({
      body: { afterSequence },
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: NOTE_API_PATHS.notesResults,
      schema: NoteResultsResponseSchema,
      signal,
      timeoutMs,
    });
    if (body.results.length === 0) {
      return { resultCount, unneededFiles, waiting: body.waiting };
    }
    unneededFiles.push(...(await outbox.recordNoteResults(body.results)));
    resultCount += body.results.length;
  }
}

/**
 * Sends the outbox's notes to the primary host and records what became of them, in two steps:
 *
 * 1. Send every note not yet sent on this connection, in order, until one is refused.
 * 2. Ask for the results after the last one the outbox holds, and record them.
 *
 * Throws if the host can't be reached or answers with an error.
 */
export async function exchangeNotes(options: NoteExchangeOptions): Promise<NoteExchange> {
  const sent = await sendNotes(options);
  const collected = await collectResults(options);
  return { ...sent, ...collected };
}
