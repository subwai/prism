import { outboxRows } from '#data/activity/outbox-rows';
import { describe, expect, test } from 'vitest';

const NOTHING_WAITS = {
  setAsideEdits: 0,
  wait: null,
  waitingAddBytes: 0,
  waitingAdds: 0,
  waitingEdits: 0,
};

describe('the outbox rows of the activity panel', () => {
  test('a folder library has no outbox, so no rows', () => {
    expect(outboxRows(null)).toEqual([]);
  });

  test('say all is sent, dimmed, and keep the note for set-aside edits', () => {
    expect(outboxRows({ ...NOTHING_WAITS, setAsideEdits: 2 })).toEqual([
      { active: false, label: 'Edits to send', note: '2 set aside by the host', value: 'All sent' },
      { active: false, label: 'Photos to upload', value: 'None' },
    ]);
  });

  test('move along while sending and uploading, and wait, dimmed, while the host is offline', () => {
    const waiting = {
      ...NOTHING_WAITS,
      waitingAddBytes: 2_000_000,
      waitingAdds: 1,
      waitingEdits: 3,
    };
    expect(outboxRows({ ...waiting, wait: { kind: 'uploading' } })).toEqual([
      { active: true, label: 'Edits to send', note: '', value: '3 waiting · Uploading' },
      { active: true, label: 'Photos to upload', value: '1 · 2.0 MB' },
    ]);
    expect(outboxRows({ ...waiting, wait: { kind: 'host-offline' } })[0]).toMatchObject({
      active: false,
      value: '3 waiting · Host offline',
    });
    expect(
      outboxRows({
        ...waiting,
        wait: { detail: 'A viewer can’t edit photos.', kind: 'refused' },
      })[0]?.value,
    ).toBe('3 waiting · A viewer can’t edit photos.');
  });
});
