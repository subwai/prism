import type { HostApiDeps } from '#hosts/host-api';
import type { DecideEditInput, EditsForOwner } from '@prism/shared';
import {
  HOST_API_VERSION,
  NOTE_API_PATHS,
  NotesForOwnerResponseSchema,
  PRISM_HEADERS,
  WritingStateSchema,
} from '@prism/sync';
import { object } from 'valibot';

// An owner's side of the edits that wait on a primary host: the note routes of `@prism/sync`'s
// `protocol/notes.ts` that only an owner may call, over main's connection to the host.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };
const DEFAULT_TIMEOUT_MS = 10_000;

/** The edits waiting on `hostId` for an owner, and whether it writes into its library. */
export async function fetchEditsForOwner(
  deps: HostApiDeps,
  hostId: string,
): Promise<EditsForOwner> {
  const { body } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'GET',
      path: NOTE_API_PATHS.notesForOwner,
      schema: NotesForOwnerResponseSchema,
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
  );
  return {
    edits: body.questions.map((question) => ({
      decisions: question.decisions,
      deviceId: question.deviceId,
      editKind: question.noteKind,
      itemCount: question.itemCount,
      opId: question.opId,
      waiting: question.waiting,
    })),
    failedDevices: body.failedDevices,
    writing: body.writing,
  };
}

/** Applies the waiting edit `input.opId` on its host, or sets it aside. */
export async function decideHostEdit(deps: HostApiDeps, input: DecideEditInput): Promise<void> {
  await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      body: { decision: input.decision, opId: input.opId },
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: NOTE_API_PATHS.notesDecision,
      schema: object({}),
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
  );
}

/** Turns `hostId`'s writing into its library back on after it paused. */
export async function resumeHostWriting(deps: HostApiDeps, hostId: string): Promise<void> {
  await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: NOTE_API_PATHS.notesWritingResume,
      schema: WritingStateSchema,
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
  );
}
