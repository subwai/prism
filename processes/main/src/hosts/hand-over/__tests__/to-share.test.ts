import type { CopiedPage, ToShareThreadAPI } from '#hosts/hand-over/thread-api';
import { runHandOverToShare } from '#hosts/hand-over/to-share';
import type { CatalogHandOverState } from '@prism/catalog';
import { type HandOverActivity, serve, WorkerClient } from '@prism/shared';
import { describe, expect, it } from 'vitest';

/**
 * Catalogs of `total` files, copied a file a page, whose share catalog's last hand-over is
 * `state`, answered as the hand-over thread answers. Returns where each page was asked from.
 */
function catalogsOf(total: number, state: Partial<CatalogHandOverState> = {}) {
  const asked: string[] = [];
  const api: ToShareThreadAPI = {
    copyPage: ({ resumeFrom }): CopiedPage => {
      asked.push(resumeFrom);
      const next = Number(resumeFrom || 0) + 1;
      return { files: 1, isLast: next === total, resumeFrom: String(next) };
    },
    countLeft: (resumeFrom) => total - Number(resumeFrom || 0),
    hasLibrary: () => true,
    state: () => ({
      handOverId: null,
      isFinished: false,
      resumeFrom: null,
      ...state,
    }),
  };
  return { api, asked, catalogs: clientOf(api) };
}

/** A client of `api`, as main calls the hand-over thread. */
function clientOf(api: ToShareThreadAPI): WorkerClient<ToShareThreadAPI> {
  const client = new WorkerClient<ToShareThreadAPI>((request) => {
    serve(api, request).then((response) => client.receive(response));
  });
  return client;
}

/** Runs a hand-over with `catalogs`, and returns every activity it reported. */
async function reportsOf(catalogs: WorkerClient<ToShareThreadAPI>): Promise<HandOverActivity[]> {
  const reports: HandOverActivity[] = [];
  await runHandOverToShare({
    catalogs,
    handOverId: 'id',
    hostName: 'Attic',
    report: (activity) => reports.push(activity),
  });
  return reports;
}

/** A copy that fails, as when the share's catalog stays locked. */
function failToCopy(): never {
  throw new Error('The share’s catalog is busy.');
}

const subject = { direction: 'from-host', hostName: 'Attic' } as const;

describe('runHandOverToShare', () => {
  it('counts what there is, then reports each page the share’s catalog keeps', async () => {
    const reports = await reportsOf(catalogsOf(2).catalogs);
    expect(reports).toEqual([
      { ...subject, kind: 'counting' },
      { ...subject, kind: 'sending', sent: 0, total: 2 },
      { ...subject, kind: 'sending', sent: 1, total: 2 },
      { ...subject, kind: 'done', sent: 2 },
    ]);
  });

  it('carries on where the same hand-over stopped', async () => {
    const { asked, catalogs } = catalogsOf(3, { handOverId: 'id', resumeFrom: '2' });
    const reports = await reportsOf(catalogs);
    expect(asked).toEqual(['2']);
    expect(reports.at(1)).toEqual({ ...subject, kind: 'sending', sent: 2, total: 3 });
  });

  it('starts over after another hand-over, or a finished one', async () => {
    const other = catalogsOf(2, { handOverId: 'other', resumeFrom: '1' });
    await reportsOf(other.catalogs);
    expect(other.asked).toEqual(['', '1']);

    const finished = catalogsOf(2, { handOverId: 'id', isFinished: true, resumeFrom: '2' });
    await reportsOf(finished.catalogs);
    expect(finished.asked).toEqual(['', '1']);
  });

  it('says why it stopped, and how far it got, rather than throwing', async () => {
    const { api } = catalogsOf(2);
    const reports = await reportsOf(clientOf({ ...api, copyPage: failToCopy }));
    expect(reports.at(-1)).toEqual({
      ...subject,
      error: 'The share’s catalog is busy.',
      kind: 'failed',
      sent: 0,
      total: 2,
    });
  });
});
