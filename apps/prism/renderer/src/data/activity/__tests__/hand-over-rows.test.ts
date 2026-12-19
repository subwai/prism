import { handOverRows } from '#data/activity/hand-over-rows';
import { describe, expect, it } from 'vitest';

const hostName = 'Attic';
const direction = 'to-host';

describe('handOverRows', () => {
  it('names which way a hand-over goes', () => {
    const [row] = handOverRows({ direction: 'from-host', hostName, kind: 'counting' });
    expect(row).toMatchObject({ label: 'Hand-over from Attic', value: 'Counting' });
  });

  it('has no row until a hand-over starts', () => {
    expect(handOverRows(null)).toEqual([]);
  });

  it('counts the photos and videos that have reached the host', () => {
    expect(handOverRows({ direction, hostName, kind: 'sending', sent: 1500, total: 6000 })).toEqual(
      [
        {
          active: true,
          label: 'Hand-over to Attic',
          note: '1,500 of 6,000 photos and videos',
          progress: 0.25,
          value: 'Sending',
        },
      ],
    );
  });

  it('says why one stopped, keeping how far it got', () => {
    const [row] = handOverRows({
      direction,
      error: 'The host is offline.',
      hostName,
      kind: 'failed',
      sent: 300,
      total: 600,
    });
    expect(row).toMatchObject({
      active: false,
      progress: 0.5,
      value: 'Stopped: The host is offline.',
    });
  });

  it('asks for a host update when the host reads none of its formats', () => {
    const [row] = handOverRows({ direction, hostName, kind: 'host-needs-update' });
    expect(row).toMatchObject({ active: false, value: 'Update Prism Host first' });
  });

  it('is done once every page reached the host', () => {
    const [row] = handOverRows({ direction, hostName, kind: 'done', sent: 6000 });
    expect(row).toMatchObject({ active: false, note: '6,000 photos and videos', progress: 1 });
  });
});
