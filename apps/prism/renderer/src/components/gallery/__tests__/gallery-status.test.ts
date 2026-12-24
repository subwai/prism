import { statusText } from '#components/gallery/gallery-status';
import { expect, test } from 'vitest';

function text(
  count: number,
  {
    loading = false,
    unread = 0,
    unsupported = 0,
    details = false,
    isHost = false,
    offline = false,
    pending = false,
  } = {},
) {
  return statusText(
    'filmstrip',
    { count, loading, unread, unsupported },
    { isHost, offline, pending, reading: details && unread > 0 && !offline },
  );
}

test('a view that has found nothing yet says it is reading the folder', () => {
  expect(text(0, { loading: true })).toBe('Reading folder…');
});

test('a view counts what it has found so far', () => {
  expect(text(1234, { loading: true })).toBe('1,234 photos so far…');
});

test('a view read to the end shows the total', () => {
  expect(text(1234, { unread: 5 })).toBe('1,234 photos');
});

test('a view whose order needs photos’ details says how many are still to read', () => {
  expect(text(1234, { details: true, unread: 412_000 })).toBe(
    '1,234 photos · Reading photo details, 412,000 to go',
  );
});

test('a view says how many files it cannot show, as no view shows them', () => {
  expect(text(1234, { unsupported: 1 })).toBe('1,234 photos · 1 unsupported file');
});

test('a view counts its unsupported files as it reads', () => {
  expect(text(1234, { loading: true, unsupported: 37 })).toBe(
    '1,234 photos · 37 unsupported files so far…',
  );
});
