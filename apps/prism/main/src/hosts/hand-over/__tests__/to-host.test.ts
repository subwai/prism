import type { ToHostThreadAPI } from '#hosts/hand-over/thread-api';
import { runHandOverToHost } from '#hosts/hand-over/to-host';
import { type HandOverActivity, serve, WorkerClient } from '@prism/shared';
import {
  DETAILS_FORMAT_VERSION,
  HOST_API_PATHS,
  type JsonRequestOptions,
  type SyncTransportClient,
} from '@prism/sync';
import { describe, expect, it } from 'vitest';

const FILE = { details: '{}', modifiedTimeMs: 1, path: 'a.jpg', sizeBytes: 1 };

/** A catalog of `total` files, read a file a page, answered as the hand-over thread answers. */
function catalogOf(total: number): WorkerClient<ToHostThreadAPI> {
  const api: ToHostThreadAPI = {
    countLeft: (resumeFrom) => total - Number(resumeFrom || 0),
    hasLibrary: () => true,
    readPage: (resumeFrom) => {
      const next = Number(resumeFrom || 0) + 1;
      return Promise.resolve({ files: [FILE], isLast: next === total, resumeFrom: String(next) });
    },
  };
  const client = new WorkerClient<ToHostThreadAPI>((request) => {
    serve(api, request).then((response) => client.receive(response));
  });
  return client;
}

/** A host whose last hand-over kept pages up to `resumeFrom`, and that reads `formats`. */
function hostAt(
  resumeFrom: string | null,
  formats = [DETAILS_FORMAT_VERSION],
): SyncTransportClient {
  const requestJson = (options: JsonRequestOptions<unknown>) => {
    const state =
      options.path === HOST_API_PATHS.handOver
        ? { handOverId: 'id', isFinished: false, readableDetailsFormats: formats, resumeFrom }
        : {};
    return Promise.resolve({ body: state, headers: {}, status: 200 });
  };
  return { requestJson } as unknown as SyncTransportClient;
}

/** Runs a hand-over of `total` files to `host`, and returns every activity it reported. */
async function reportsOf(total: number, host: SyncTransportClient): Promise<HandOverActivity[]> {
  const reports: HandOverActivity[] = [];
  await runHandOverToHost({
    catalog: catalogOf(total),
    handOverId: 'id',
    hostName: 'Attic',
    report: (activity) => reports.push(activity),
    withHost: (send) => send(host),
  });
  return reports;
}

describe('runHandOverToHost', () => {
  it('counts what there is, then reports each page the host keeps', async () => {
    const reports = await reportsOf(2, hostAt(null));
    expect(reports).toEqual([
      { direction: 'to-host', hostName: 'Attic', kind: 'counting' },
      { direction: 'to-host', hostName: 'Attic', kind: 'sending', sent: 0, total: 2 },
      { direction: 'to-host', hostName: 'Attic', kind: 'sending', sent: 1, total: 2 },
      { direction: 'to-host', hostName: 'Attic', kind: 'sending', sent: 2, total: 2 },
      { direction: 'to-host', hostName: 'Attic', kind: 'done', sent: 2 },
    ]);
  });

  it('counts what an earlier run sent when it carries on', async () => {
    const reports = await reportsOf(3, hostAt('2'));
    expect(reports.at(1)).toEqual({
      direction: 'to-host',
      hostName: 'Attic',
      kind: 'sending',
      sent: 2,
      total: 3,
    });
    expect(reports.at(-1)).toEqual({
      direction: 'to-host',
      hostName: 'Attic',
      kind: 'done',
      sent: 3,
    });
  });

  it('sends nothing to a host that reads none of its details formats', async () => {
    const reports = await reportsOf(2, hostAt(null, [DETAILS_FORMAT_VERSION + 1]));
    expect(reports.at(-1)).toEqual({
      direction: 'to-host',
      hostName: 'Attic',
      kind: 'host-needs-update',
    });
  });

  it('says why it stopped, and how far it got, rather than throwing', async () => {
    const reports: HandOverActivity[] = [];
    const ended = await runHandOverToHost({
      catalog: catalogOf(2),
      handOverId: 'id',
      hostName: 'Attic',
      report: (activity) => reports.push(activity),
      withHost: () => Promise.reject(new Error('The host is offline.')),
    });
    expect(ended).toEqual({
      direction: 'to-host',
      error: 'The host is offline.',
      hostName: 'Attic',
      kind: 'failed',
      sent: 0,
      total: 2,
    });
    expect(reports.at(-1)).toEqual(ended);
  });
});
