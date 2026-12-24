import type { LoadedHostIdentity } from '#auth/identity';
import { closeHostDatabase, type HostDatabase, openHostDatabase } from '#database/open';
import { HostEventBroadcaster } from '#library/event-broadcaster';
import { HostLibraryRuntime } from '#library/host-library';
import type { HostNotes } from '#notes/host-notes';
import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { readVolumeIdentity } from '@prism/library';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { onTestFinished } from 'vitest';

// A primary host's library on temp folders, with its notes, for tests of the note applier: the
// real library runtime, catalog and safe writer, with the host database in memory.

const require = createRequire(import.meta.url);

/**
 * Inserts an empty XMP APP1 segment with whitespace padding right after a JPEG's SOI marker so
 * rating writes succeed in place via `@prism/file-tags` instead of cold-booting Perl ExifTool on
 * every test (`PhotoLibrary.close()` shuts ExifTool down after each test).
 */
function withXmpPadding(jpeg: Buffer): Buffer {
  const packet = Buffer.from(
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"/>
 </rdf:RDF>
</x:xmpmeta>
${' '.repeat(256)}
<?xpacket end="w"?>`,
  );
  const content = Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'), packet]);
  const header = Buffer.from([0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), header, content, jpeg.subarray(2)]);
}

/** The test media files, by name. */
export const MEDIA = {
  clip: require.resolve('@prism/test-media/clip.mp4'),
  /** A 2 KB JPEG with XMP padding room so ratings write in place without spawning ExifTool. */
  photo: withXmpPadding(readFileSync(require.resolve('@prism/test-media/small.jpg'))),
} as const;

/**
 * The host key the test runtimes are opened with. No primary record names it unless a test keeps
 * one, so their operation logs write nothing unless a test asks.
 */
export const TEST_HOST_KEY = `sha256:${'e'.repeat(64)}`;

/** The primary host the test runtimes are opened as. Only a mirror uses its private key. */
const TEST_PRIMARY_IDENTITY: LoadedHostIdentity = {
  certificatePem: '',
  hostId: 'test-host',
  libraryId: 'test-library',
  libraryRootFileId: null,
  libraryRootPath: null,
  libraryVolumeId: null,
  name: 'Test Host',
  privateKeyPem: '',
  publicKeyDer: new Uint8Array(),
  publicKeyDerBase64: '',
  role: 'primary',
  spkiFingerprint: TEST_HOST_KEY,
};

/** What a library's file holds: a copy of the file at a path, such as a test media file, or bytes. */
export type FileContent = string | Buffer;

/** Writes `files`, by library path, into the folder `root`. */
async function writeLibraryFiles(root: string, files: Record<string, FileContent>): Promise<void> {
  for (const [id, content] of Object.entries(files)) {
    const file = path.join(root, ...id.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- a few files, set up in order
    await mkdir(path.dirname(file), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop
    await (typeof content === 'string' ? copyFile(content, file) : writeFile(file, content));
  }
}

/** A primary host's library at a temp root holding `files`, opened and read into its catalog. */
export async function openPrimaryLibrary(
  files: Record<string, FileContent>,
  options: {
    dataDir?: string;
    hostDb?: HostDatabase;
    nowMs?: () => number;
    outsideQuietTimeMs?: number;
    ownerConfirmationLimit?: number;
    root?: string;
  } = {},
) {
  const root = options.root ?? (await makeTempFolder('prism-notes-library-'));
  await writeLibraryFiles(root, files);
  const hostDb = options.hostDb ?? openHostDatabase(':memory:');
  const dataDir = options.dataDir ?? (await makeTempFolder('prism-notes-data-'));
  const events = new HostEventBroadcaster({ heartbeatIntervalMs: 0 });
  const runtime = await HostLibraryRuntime.open({
    dataDir,
    events,
    hostDb,
    hostIdentity: TEST_PRIMARY_IDENTITY,
    // As a host set up on this folder checks it, which also tells the library it is on a host.
    identityCheck: { kind: 'volume', ...(await readVolumeIdentity(root)) },
    inProcessCatalog: true,
    libraryId: 'test-library',
    libraryRootPath: root,
    nowMs: options.nowMs,
    onBecamePrimary: () => null,
    onMirrorProblemChanged: () => null,
    outsideQuietTimeMs: options.outsideQuietTimeMs,
    ownerConfirmationLimit: options.ownerConfirmationLimit,
    snapshotIntervalMs: 0,
  });
  let isClosed = false;
  const close = async () => {
    if (isClosed) {
      return;
    }
    isClosed = true;
    await runtime.close();
    events.close();
  };
  onTestFinished(async () => {
    await close();
    if (!options.hostDb) {
      closeHostDatabase(hostDb);
    }
  });
  await runtime.waitUntilReady();
  const notes = runtime.primary?.notes as HostNotes;
  await notes.applier.whenIdle();
  return { close, dataDir, hostDb, notes, root, runtime };
}

/** Applies every note that can be applied now. */
export async function applyNotes(notes: HostNotes): Promise<void> {
  notes.applier.wake();
  await notes.applier.whenIdle();
}
