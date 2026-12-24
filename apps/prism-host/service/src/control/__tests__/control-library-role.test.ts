import { requirePresent } from '#__tests__/test-media';
import { sendControlHttp } from '#control/__tests__/helpers';
import { HOST_CONTROL_PATHS } from '#control/types';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import { makeNote, pairDevice, sendNotes } from '#notes/__tests__/test-notes';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { startPrismHost } from '#server/host-server';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Starts a host with no library and no paired device, and returns ways to use its control API. */
async function startHostWithControl() {
  const tempDirs: string[] = [];
  // These run last first, so the folders go only once the host has stopped writing to them.
  onTestFinished(() => cleanupTempDirs(tempDirs));
  const makeTempDir = () => makeTrackedTempDir(tempDirs);
  const libraryRoot = makeTempDir();
  const dataDir = makeTempDir();
  const host = await startPrismHost({
    allowedBrowseRoots: [libraryRoot],
    announce: false,
    controlHeartbeatIntervalMs: 0,
    controlServer: true,
    dataDir,
    host: '127.0.0.1',
    inProcessCatalog: true,
    port: 0,
    snapshotIntervalMs: 0,
  });
  onTestFinished(() => host.close());
  const { port, token } = requirePresent(host.controlServer, 'host.controlServer');
  const send = (method: string, controlPath: string, body?: object) =>
    sendControlHttp({
      body: body && JSON.stringify(body),
      method,
      path: controlPath,
      port,
      token,
    });
  return {
    chooseLibrary: () => send('PUT', HOST_CONTROL_PATHS.libraryRoot, { path: libraryRoot }),
    dataDir,
    host,
    makePrimary: () => send('POST', HOST_CONTROL_PATHS.libraryPrimary),
    makeTempDir,
    send,
  };
}

test('makes the host the primary, once, for someone at the host with no device paired', async () => {
  const { chooseLibrary, host, makePrimary, send } = await startHostWithControl();

  // Without a library, there is nothing to be the primary of.
  expect(await makePrimary()).toMatchObject({ status: 409 });
  await chooseLibrary();

  expect(await makePrimary()).toMatchObject({ json: { hostRole: 'primary' }, status: 200 });
  expect(await send('GET', HOST_CONTROL_PATHS.status)).toMatchObject({ json: { role: 'primary' } });
  // Its library is open as a primary's, which takes devices' edits.
  expect(host.library?.primary).toBeTruthy();
  expect(await makePrimary()).toMatchObject({ status: 409 });
});

test('refuses to make a mirror without a primary, or to change the address of none', async () => {
  const { host, makeTempDir, send } = await startHostWithControl();
  const location = makeTempDir();
  const makeMirror = (primaryOrigin: string, place: string) =>
    send('POST', HOST_CONTROL_PATHS.libraryMirror, {
      code: 'ABCD-EFGH',
      location: place,
      primaryOrigin,
    });

  // Only the folders the host may share can hold the copy.
  expect(await makeMirror('https://127.0.0.1:1', location)).toMatchObject({ status: 403 });
  expect(await makeMirror('http://127.0.0.1:1', location)).toMatchObject({ status: 400 });
  expect(
    await send('PUT', HOST_CONTROL_PATHS.libraryMirrorPrimaryAddress, {
      primaryOrigin: 'https://127.0.0.1:1',
    }),
  ).toMatchObject({ status: 409 });
  expect(host.identity.role).toBe('read-only');
});

test('lists the edits a primary holds for an owner, and records what is said of them', async () => {
  const { chooseLibrary, dataDir, host, makePrimary, send } = await startHostWithControl();
  const forOwner = () => send('GET', HOST_CONTROL_PATHS.notesForOwner);
  const decide = (decision: string, opId: string) =>
    send('POST', HOST_CONTROL_PATHS.notesDecision, { decision, opId });
  await chooseLibrary();
  // Only a primary takes edits, and only a mirror has a copy to follow.
  expect(await forOwner()).toMatchObject({ status: 409 });
  await makePrimary();
  expect(await send('GET', HOST_CONTROL_PATHS.libraryMirror)).toMatchObject({ status: 409 });
  expect(
    await send('POST', HOST_CONTROL_PATHS.libraryMirrorApproval, { throughSequence: 1 }),
  ).toMatchObject({ status: 409 });

  // A laptop whose clock is two days ahead rates the library's folder.
  const db = openHostDatabase(path.join(dataDir, HOST_DB_FILE_NAME));
  const laptop = pairDevice(db, 'laptop');
  const note = makeNote(
    laptop,
    { folder: { fileIdHint: null, path: 'Trips' }, kind: 'rate-folder', rating: 3 },
    { counter: 0, wallTimeMs: Date.now() + 2 * DAY_MS },
  );
  sendNotes(db, laptop, [note]);
  closeHostDatabase(db);
  const { applier } = requirePresent(host.library?.primary, 'the primary').notes;
  applier.wake();
  await applier.whenIdle();

  const { json } = await forOwner();
  expect(json).toMatchObject({
    failedDevices: [],
    questions: [{ deviceId: 'laptop', waiting: 'clock-too-far-ahead' }],
  });
  const opId = (json as { questions: { opId: string }[] }).questions[0]?.opId ?? '';
  expect(await decide('apply', opId)).toMatchObject({ status: 409 });
  const unknownOpId = `${opId.slice(0, -1)}${opId.endsWith('0') ? '1' : '0'}`;
  expect(await decide('set-aside', unknownOpId)).toMatchObject({ status: 404 });
  expect(await decide('set-aside', opId)).toMatchObject({ status: 200 });
  await applier.whenIdle();
  expect(await forOwner()).toMatchObject({ json: { questions: [] } });
});
