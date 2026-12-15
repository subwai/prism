import { openHostDatabase } from '#database/open';
import {
  findDeviceNote,
  findLowestDeviceSequence,
  listDevicesWithNotes,
} from '#repositories/notes';
import { expect, test } from 'vitest';

/** The query plans of `run`'s statements on `db`, by asking SQLite to explain each. */
function plansOf(db: ReturnType<typeof openHostDatabase>, run: () => void): string[] {
  const plans: string[] = [];
  const prepare = db.$client.prepare.bind(db.$client);
  db.$client.prepare = (text: string) => {
    if (/^\s*select/iu.test(text)) {
      const parameterCount = text.split('?').length - 1;
      const parameters = Array.from({ length: parameterCount }, () => null);
      const rows = prepare(`EXPLAIN QUERY PLAN ${text}`).all(...parameters);
      plans.push(rows.map((row) => String(row.detail)).join('\n'));
    }
    return prepare(text);
  };
  try {
    run();
  } finally {
    db.$client.prepare = prepare;
  }
  return plans;
}

test('a device’s notes are found through notes_device_sequence', () => {
  const db = openHostDatabase(':memory:');
  const plans = plansOf(db, () => {
    findDeviceNote(db, { deviceId: 'laptop', sequence: 2 });
    findLowestDeviceSequence(db, 'laptop');
    listDevicesWithNotes(db);
  });
  expect(plans).toHaveLength(3);
  for (const plan of plans) {
    expect(plan).toMatch(/notes_device_sequence/u);
  }
});
