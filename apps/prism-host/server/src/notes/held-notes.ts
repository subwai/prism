import type { FailedDevice, NoteWait, OwnerQuestion } from '@prism/sync';

/**
 * Why each device's next note isn't being applied, as its last turn found: the wait its device
 * sees, and, for a note an owner can answer, the question the owner sees. Kept in memory: every
 * turn works it out again, so after a restart the first look finds it anew.
 */
export class HeldNotes {
  readonly #waits = new Map<string, NoteWait>();
  readonly #questions = new Map<string, OwnerQuestion>();

  /** Forgets why the device's next note was held, as its next turn starts. */
  release(deviceId: string): void {
    this.#waits.delete(deviceId);
    this.#questions.delete(deviceId);
  }

  /** Holds the device's next note for `wait`, and lists `question` for an owner if there is one. */
  hold(deviceId: string, held: { wait: NoteWait; question: OwnerQuestion | null }): void {
    this.#waits.set(deviceId, held.wait);
    if (held.question) {
      this.#questions.set(deviceId, held.question);
    }
  }

  /** Why the device's next note was held, if its last turn held it. */
  waitOf(deviceId: string): NoteWait | undefined {
    return this.#waits.get(deviceId);
  }

  /** The held notes an owner can answer. */
  questions(): OwnerQuestion[] {
    return [...this.#questions.values()];
  }

  /** The devices whose next note failed to apply, and why. */
  failedDevices(): FailedDevice[] {
    return [...this.#waits].flatMap(([deviceId, wait]) =>
      wait.kind === 'failed' ? [{ detail: wait.detail, deviceId }] : [],
    );
  }
}
