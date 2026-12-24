import { keepReceivedPrimaryRecords, readNewestPrimaryRecord } from '#auth/primary-records';
import { compareWithPrimary } from '#mirror/changes/compare-with-primary';
import { approveMassChange, followLog } from '#mirror/changes/follow-log';
import { copyMissingFiles } from '#mirror/files/copy-missing-files';
import { clearIncomingFiles } from '#mirror/files/download-file';
import { deleteExpiredKeptFiles } from '#mirror/files/kept-files';
import { mayHaveRoundedTimes } from '#mirror/files/rounded-times';
import type { Mirror } from '#mirror/mirror';
import { isMirrorFolder } from '#mirror/mirror-folder';
import type { MirrorProblem } from '#mirror/mirror-problem';
import { takeOverIfNamed } from '#mirror/take-over/take-over';
import { findMirrorProgress, saveCaughtUpTime } from '#repositories/mirror-progress';
import type { MissingFilePlace } from '#repositories/missing-files';
import { debug, errorMessage, RepeatingRun } from '@prism/shared';
import {
  type ExpectedSigner,
  fingerprintsEqual,
  OPERATION_API_PATHS,
  PrimaryRecordsResponseSchema,
  type SyncTransportClient,
} from '@prism/sync';

const log = debug('host:mirror');

const CHECK_INTERVAL_MS = 30_000;

/** How often to compare all the primary holds, for changes that never reached its log. */
const COMPARE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

/** How soon to compare again after one stopped, as the files may be back by then. */
const COMPARE_AGAIN_MS = 6 * 60 * 60 * 1000;

export interface MirrorPullerOptions {
  mirror: Mirror;
  /** This host's public-key fingerprint, which a primary record names to make it the primary. */
  hostKey: string;
  /** Connects to the primary, for one check. */
  connectPrimary: () => Promise<SyncTransportClient>;
  /** The library's current owners, who sign which host is the primary. */
  listOwners: () => readonly ExpectedSigner[];
  /** How often to look for new entries in the primary's log. */
  checkIntervalMs?: number;
  /** Maximum files a comparison may delete or replace without owner confirmation; for tests. */
  massChangeLimit?: number;
  /** Hears that this host took over as the primary, so the puller has to be closed. */
  onBecamePrimary: () => void;
  /** Hears when a check finds another problem than the one before, or `null` once it is gone. */
  onProblemChanged?: (problem: MirrorProblem | null) => void;
}

/**
 * Keeps this host's copy of the library up to date with the primary's, one way. The first check
 * compares the two, which finds every file to copy when the mirror is new, and one does so again
 * every week. Every check applies what is new in the primary's log, then copies missing files until
 * it is time for the next check, so new changes never wait behind a long first copy.
 */
export class MirrorPuller {
  readonly #options: MirrorPullerOptions;
  readonly #checkIntervalMs: number;
  readonly #run: RepeatingRun;
  readonly #timer: NodeJS.Timeout;
  #problem: MirrorProblem | null = null;
  /** Where copying carries on, or `null` to start from the newest file. */
  #place: MissingFilePlace | null = null;
  #hasClearedIncoming = false;
  /** The comparison that stopped, or that an owner approved and is still to be done. */
  #pausedComparison: { atMs: number; isApproved: boolean; problem: MirrorProblem } | null = null;

  constructor(options: MirrorPullerOptions) {
    this.#options = options;
    this.#checkIntervalMs = options.checkIntervalMs ?? CHECK_INTERVAL_MS;
    this.#run = new RepeatingRun(
      async (signal) => {
        this.#setProblem(await this.#check(signal));
      },
      (error) => {
        log('check failed: %s', errorMessage(error));
        this.#setProblem({ kind: 'failed', message: errorMessage(error) });
      },
    );
    this.#timer = setInterval(() => this.#run.ask(), this.#checkIntervalMs);
    this.#timer.unref();
    this.#run.ask();
  }

  /** What stopped the last check, or `null` if nothing did. */
  get problem(): MirrorProblem | null {
    return this.#problem;
  }

  /** The check under way, if one is; for tests. */
  get underWay(): Promise<void> | undefined {
    return this.#run.underWay;
  }

  /**
   * An owner's go-ahead for the mass change that stopped the mirror, up to the log entry the
   * problem named, so changes made since are counted again.
   */
  approveMassChange(throughSequence: number): void {
    approveMassChange(this.#options.mirror.db, throughSequence);
    // The log may have stopped at a mass change of its own, and that is then the one confirmed.
    if (this.#pausedComparison && this.#pausedComparison.problem === this.#problem) {
      this.#pausedComparison.isApproved = true;
    }
    this.checkAgain();
  }

  /** Checks at once, without what stopped the last check, which may have been put right. */
  checkAgain(): void {
    this.#setProblem(null);
    this.#run.ask();
  }

  async close(): Promise<void> {
    clearInterval(this.#timer);
    this.#run.close();
    await this.#run.underWay;
  }

  #setProblem(problem: MirrorProblem | null): void {
    const isSameKind = problem?.kind === this.#problem?.kind;
    this.#problem = problem;
    if (!isSameKind) {
      this.#options.onProblemChanged?.(problem);
    }
  }

  async #check(signal: AbortSignal): Promise<MirrorProblem | null> {
    const { mirror } = this.#options;
    const untilMs = mirror.nowMs() + this.#checkIntervalMs;
    if (!(await isMirrorFolder(mirror.folder, mirror.identity))) {
      return { kind: 'folder-missing' };
    }
    if (!this.#hasClearedIncoming) {
      await clearIncomingFiles(mirror);
      this.#hasClearedIncoming = true;
    }
    let client: SyncTransportClient;
    try {
      client = await this.#options.connectPrimary();
    } catch (error) {
      return { kind: 'unreachable', message: errorMessage(error) };
    }
    try {
      const problem =
        (await this.#checkPrimary(client, signal)) ?? (await this.#catchUp(client, signal));
      if (problem) {
        return problem;
      }
      saveCaughtUpTime(mirror.db, mirror.nowMs());
      // Only now: while the log is stopped, such as at a mass delete, the good copies stay.
      await deleteExpiredKeptFiles(mirror, signal);
      const run = await copyMissingFiles(mirror, { client, place: this.#place, signal, untilMs });
      this.#place = run.kind === 'time-up' ? run.place : null;
      if (run.kind === 'finished' && takeOverIfNamed(mirror.db, this.#options.hostKey)) {
        this.#options.onBecamePrimary();
      }
      return run.kind === 'folder-missing' || run.kind === 'low-on-space' ? run : null;
    } finally {
      await client.close();
    }
  }

  /**
   * Checks that the host it is connected to is the library's primary, as its owners signed, or was
   * until they named this mirror the next one: it then has what this one still needs to take over.
   */
  async #checkPrimary(
    client: SyncTransportClient,
    signal: AbortSignal,
  ): Promise<MirrorProblem | null> {
    const { db, identity } = this.#options.mirror;
    const { body } = await client.requestJson({
      method: 'GET',
      path: OPERATION_API_PATHS.primaryRecords,
      schema: PrimaryRecordsResponseSchema,
      signal,
    });
    const reason = keepReceivedPrimaryRecords(db, {
      libraryId: identity.libraryId,
      owners: this.#options.listOwners(),
      received: body.records,
    });
    if (reason !== null) {
      return { kind: 'untrusted-primary', reason };
    }
    const primaryKey = readNewestPrimaryRecord(db)?.primaryHostKey ?? '';
    const isExpected = [client.peerFingerprint, this.#options.hostKey].some((key) =>
      fingerprintsEqual(primaryKey, key),
    );
    return isExpected ? null : { kind: 'not-the-primary' };
  }

  /** Brings the mirror up to date with the primary's log, or by comparing the two. */
  async #catchUp(client: SyncTransportClient, signal: AbortSignal): Promise<MirrorProblem | null> {
    const { mirror } = this.#options;
    const { comparedAtMs, lastApplied } = findMirrorProgress(mirror.db);
    if (comparedAtMs !== null) {
      const problem = await followLog(mirror, { client, signal });
      if (findMirrorProgress(mirror.db).lastApplied?.sequence !== lastApplied?.sequence) {
        // The entries may name new files, which come first.
        this.#place = null;
      }
      if (problem && problem.kind !== 'out-of-step') {
        return problem;
      }
      const isDue = mirror.nowMs() - comparedAtMs >= COMPARE_INTERVAL_MS;
      if (!problem && !isDue) {
        return null;
      }
    }
    return this.#compare(client, signal);
  }

  /** Compares with the primary, unless that stopped a short while ago and nobody approved it. */
  async #compare(client: SyncTransportClient, signal: AbortSignal): Promise<MirrorProblem | null> {
    const { mirror } = this.#options;
    const paused = this.#pausedComparison;
    if (paused && !paused.isApproved && mirror.nowMs() - paused.atMs < COMPARE_AGAIN_MS) {
      return paused.problem;
    }
    const approvedKind = paused?.isApproved ? paused.problem.kind : null;
    const problem = await compareWithPrimary(mirror, {
      approvedKind,
      client,
      massChangeLimit: this.#options.massChangeLimit,
      mayHaveRoundedTimes: mayHaveRoundedTimes(mirror, this.#options.hostKey),
      signal,
    });
    this.#pausedComparison = problem && { atMs: mirror.nowMs(), isApproved: false, problem };
    this.#place = null;
    return problem;
  }
}
