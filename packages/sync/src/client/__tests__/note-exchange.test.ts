import { exchangeNotes, type ExchangeOutbox, type NoteToSend } from '#client/note-exchange';
import { NOTE_API_PATHS, type NoteResult } from '#protocol/notes';
import type { JsonRequestOptions, SyncTransportClient } from '#transport/types';
import { describe, expect, it } from 'vitest';

const CHANGE = { changeNumber: 9, epoch: 'epoch-1' };

function opIdOf(sequence: number) {
  return sequence.toString(16).padStart(32, '0');
}

function noteNumbered(sequence: number): NoteToSend {
  return {
    sequence,
    signedNote: { noteJson: `{"number":${sequence}}`, signature: 'AA==', signerKey: 'AA==' },
  };
}

/** An outbox holding notes 1 to `count`, which records the results it is given. */
function fakeOutbox(count: number) {
  const notes = Array.from({ length: count }, (_note, index) => noteNumbered(index + 1));
  const recorded: NoteResult[] = [];
  const outbox: ExchangeOutbox = {
    noteResultsThrough: () => Promise.resolve(recorded.at(-1)?.sequence ?? 0),
    notesToSend: ({ afterSequence, limit }) =>
      Promise.resolve(notes.filter((note) => note.sequence > afterSequence).slice(0, limit)),
    recordNoteResults: (results) => {
      recorded.push(...results);
      return Promise.resolve(results.length > 0 ? ['/tmp/unneeded'] : []);
    },
  };
  return { outbox, recorded };
}

/** A host that keeps every note but `refuse`, and has results for `applied`. */
function fakeHost({ refuse, applied }: { refuse?: number; applied: number }) {
  const sent: number[] = [];
  const asked: number[] = [];
  const client = {
    requestJson: (options: JsonRequestOptions<unknown>) => {
      const body = options.body as { notes?: NoteToSend['signedNote'][]; afterSequence?: number };
      if (options.path === NOTE_API_PATHS.notes) {
        const receipts = (body.notes ?? []).map((note) => {
          const sequence = (JSON.parse(note.noteJson) as { number: number }).number;
          sent.push(sequence);
          return sequence === refuse
            ? { detail: 'Copied device.', kind: 'refused', reason: 'sequence-taken' }
            : { kind: 'kept', opId: opIdOf(sequence), sequence };
        });
        return Promise.resolve({ body: { receipts }, headers: {}, status: 200 });
      }
      const after = body.afterSequence ?? 0;
      asked.push(after);
      // One result an answer, so the exchange has to ask again.
      const results =
        after < applied
          ? [
              {
                change: CHANGE,
                opId: opIdOf(after + 1),
                outcome: { kind: 'applied' },
                sequence: after + 1,
              },
            ]
          : [];
      return Promise.resolve({
        body: { results, waiting: { kind: 'nothing-waiting' } },
        headers: {},
        status: 200,
      });
    },
  } as unknown as SyncTransportClient;
  return { asked, client, sent };
}

describe('exchangeNotes', () => {
  it('sends only what this connection hasn’t sent, and records every result', async () => {
    const { outbox, recorded } = fakeOutbox(3);
    const { asked, client, sent } = fakeHost({ applied: 2 });

    const exchange = await exchangeNotes({ client, outbox, sentThrough: 1 });

    expect(sent).toEqual([2, 3]);
    expect(asked).toEqual([0, 1, 2]);
    expect(recorded.map(({ sequence }) => sequence)).toEqual([1, 2]);
    expect(exchange).toEqual({
      refused: null,
      resultCount: 2,
      sentThrough: 3,
      unneededFiles: ['/tmp/unneeded', '/tmp/unneeded'],
      waiting: { kind: 'nothing-waiting' },
    });
  });

  it('stops sending at a refused note, and keeps it', async () => {
    const { outbox } = fakeOutbox(3);
    const { client } = fakeHost({ applied: 0, refuse: 2 });

    const exchange = await exchangeNotes({ client, outbox, sentThrough: 0 });

    expect(exchange.sentThrough).toBe(1);
    expect(exchange.refused).toMatchObject({ reason: 'sequence-taken' });
  });
});
