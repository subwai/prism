import { fakeHandOver } from '#components/__tests__/fake-hand-over';
import { renderInLibrary } from '#components/__tests__/render';
import { GalleryStatus } from '#components/gallery/gallery-status';
import { fakeAPI, sendActivity } from '#data/__tests__/fixtures';
import { IDLE_ACTIVITY } from '@prism/shared';
import { expect, test } from 'vitest';
import type { Locator } from 'vitest/browser';

function status(
  count: number,
  { loading = false, unread = 0, unsupported = 0, details = false } = {},
) {
  return (
    <GalleryStatus
      mode="filmstrip"
      trail={[{ id: '.', name: 'Pictures' }]}
      pending={false}
      state={{ count, loading, unread, unsupported }}
      details={details}
      selected={null}
      size={160}
      onSize={() => null}
    />
  );
}

test('a view that has found nothing yet says it is reading the folder', async () => {
  const { screen } = await renderInLibrary(status(0, { loading: true }));
  await expect.element(screen.getByText('Reading folder…')).toBeVisible();
});

test('a view counts what it has found so far', async () => {
  const { screen } = await renderInLibrary(status(1234, { loading: true }));
  await expect.element(screen.getByText('1,234 photos so far…')).toBeVisible();
});

test('a view read to the end shows the total', async () => {
  const { screen } = await renderInLibrary(status(1234, { unread: 5 }));
  await expect.element(screen.getByText('1,234 photos', { exact: true })).toBeVisible();
});

test('a view whose order needs photos’ details says how many are still to read', async () => {
  const { screen } = await renderInLibrary(status(1234, { details: true, unread: 412_000 }));
  await expect
    .element(screen.getByText('1,234 photos · Reading photo details, 412,000 to go'))
    .toBeVisible();
});

test('a view says how many files it cannot show, as no view shows them', async () => {
  const { screen } = await renderInLibrary(status(1234, { unsupported: 1 }));
  await expect.element(screen.getByText('1,234 photos · 1 unsupported file')).toBeVisible();
});

test('a view counts its unsupported files as it reads', async () => {
  const { screen } = await renderInLibrary(status(1234, { loading: true, unsupported: 37 }));
  await expect
    .element(screen.getByText('1,234 photos · 37 unsupported files so far…'))
    .toBeVisible();
});

/**
 * The hint that hovering or focusing the indicator shows, which the browser opens through the
 * indicator's `interestfor`, as nothing in the tests can.
 */
async function hintOf(indicator: Locator) {
  await expect.element(indicator).toHaveAttribute('interestfor');
  const id = indicator.element().getAttribute('interestfor') ?? '';
  const popover = document.querySelector<HTMLElement>(`[id="${id}"]`);
  expect(popover?.getAttribute('popover')).toBe('hint');
  return popover;
}

test('the indicator’s hint says that nothing is running, and the catalog up to date once checked', async () => {
  const api = fakeAPI();
  const { screen } = await renderInLibrary(status(1234), { api });
  await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'false');
  const hint = await hintOf(screen.getByRole('button', { name: '1,234 photos' }));
  expect(hint?.textContent).not.toContain('up to date');
  expect(hint?.textContent).toContain('FoldersNot checked yet');

  const lastCheck = { complete: true, endedMs: Date.now(), found: 4, fullRead: false, looked: 4 };
  sendActivity(api, { ...IDLE_ACTIVITY, lastCheck });
  await expect.poll(() => hint?.textContent).toContain('Nothing running · catalog up to date');
  expect(hint?.textContent).toContain('FoldersUp to date · checked just now');
});

test('work in the background keeps the indicator busy, and its hint lists the work', async () => {
  const api = fakeAPI();
  const { screen } = await renderInLibrary(status(1234), { api });
  sendActivity(api, {
    ...IDLE_ACTIVITY,
    jobs: { ...IDLE_ACTIVITY.jobs, details: { running: 4, waiting: 60 } },
    walk: { found: 43_112, fullRead: false, looked: 12_340 },
  });
  await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  // The view's own status stays as it is.
  await expect.element(screen.getByRole('status')).toHaveTextContent('1,234 photos');
  const hint = await hintOf(screen.getByRole('button', { name: '1,234 photos' }));
  expect(hint?.textContent).toContain('Working in the background');
  expect(hint?.textContent).toContain('FoldersChecking · 12,340 of 43,112');
  expect(hint?.textContent).toContain('Photo details4 running · 60 waiting');
  // Every row keeps its place, idle or not, so the hint never changes size.
  expect(hint?.querySelectorAll('li')).toHaveLength(8);

  sendActivity(api, IDLE_ACTIVITY);
  await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'false');
});

test('while the share is offline, the status says so and the indicator waits rather than spins', async () => {
  const api = fakeAPI();
  const { screen } = await renderInLibrary(
    status(1234, { details: true, loading: true, unread: 5 }),
    {
      api,
    },
  );
  sendActivity(api, {
    ...IDLE_ACTIVITY,
    jobs: { ...IDLE_ACTIVITY.jobs, details: { running: 0, waiting: 64 } },
    offline: true,
  });
  await expect.element(screen.getByText('1,234 photos · Share offline')).toBeVisible();
  await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'false');
  const hint = await hintOf(screen.getByRole('button', { name: '1,234 photos · Share offline' }));
  expect(hint?.textContent).toContain('Share offline · showing the catalog');

  // Back: the view's read goes on.
  sendActivity(api, IDLE_ACTIVITY);
  await expect.element(screen.getByText('1,234 photos so far…')).toBeVisible();
  await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
});

test('a hand-over to a host shows in the hint, and keeps the indicator busy while it sends', async () => {
  const handOver = fakeHandOver();
  const { screen } = await renderInLibrary(status(1234), { handOver });
  await expect.poll(() => handOver.onActivity.mock.calls.length).toBe(1);
  handOver.emit({
    direction: 'to-host',
    hostName: 'Attic',
    kind: 'sending',
    sent: 1500,
    total: 6000,
  });
  await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  const hint = await hintOf(screen.getByRole('button', { name: '1,234 photos' }));
  expect(hint?.textContent).toContain('Hand-over to AtticSending');
  expect(hint?.textContent).toContain('1,500 of 6,000 photos and videos');

  handOver.emit({ direction: 'to-host', hostName: 'Attic', kind: 'done', sent: 6000 });
  await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'false');
});

/** Says what the main process says of background work, as it does when it changes. */
function sendBackgroundPaused(api: ReturnType<typeof fakeAPI>, paused: boolean) {
  for (const [listener] of api.onBackgroundWorkPaused.mock.calls) {
    listener(paused);
  }
}

/** Opens the indicator's popover, as hovering it would, and returns it. */
async function openPopover(indicator: Locator) {
  const popover = await hintOf(indicator);
  popover?.showPopover();
  return popover;
}

test('the popover’s button pauses background work at once, before anything reports it', async () => {
  const api = fakeAPI([]);
  const { screen } = await renderInLibrary(status(1234), { api });
  const popover = await openPopover(screen.getByRole('button', { name: '1,234 photos' }));
  // The pointer can move into it, which keeps it open, to reach the button.
  expect(popover && getComputedStyle(popover).pointerEvents).not.toBe('none');
  await screen.getByRole('button', { exact: true, name: 'Pause' }).click();
  expect(api.pauseBackgroundWork).toHaveBeenCalledWith(true);
  await expect.element(screen.getByRole('button', { exact: true, name: 'Resume' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Paused: 1,234 photos' })).toBeVisible();
  expect(popover?.textContent).toContain('Background work paused');
});

/** Whether anything in the popover reaches past its sides, which would let it scroll sideways. */
function overflowsSideways(popover: HTMLElement | null) {
  return popover !== null && popover.scrollWidth > popover.clientWidth;
}

test('the popover’s title and buttons fit its width, however long the title is', async () => {
  const api = fakeAPI([]);
  const { screen } = await renderInLibrary(status(1234), { api });
  const popover = await openPopover(screen.getByRole('button', { name: '1,234 photos' }));

  const lastCheck = { complete: true, endedMs: Date.now(), found: 4, fullRead: false, looked: 4 };
  sendActivity(api, { ...IDLE_ACTIVITY, lastCheck });
  await expect.poll(() => popover?.textContent).toContain('Nothing running · catalog up to date');
  expect(overflowsSideways(popover)).toBe(false);

  // The longest title, beside both buttons.
  sendActivity(api, {
    ...IDLE_ACTIVITY,
    offline: true,
    outbox: {
      setAsideEdits: 2,
      wait: null,
      waitingAddBytes: 0,
      waitingAdds: 0,
      waitingEdits: 0,
    },
  });
  sendBackgroundPaused(api, true);
  await expect.poll(() => popover?.textContent).toContain('Background work paused · share offline');
  await expect
    .element(screen.getByRole('button', { name: 'Review Set-Aside Edits' }))
    .toBeVisible();
  expect(overflowsSideways(popover)).toBe(false);
});

test('a pause the main process fails to take goes back', async () => {
  const api = fakeAPI([]);
  api.pauseBackgroundWork.mockRejectedValue(new Error('No window.'));
  const { screen } = await renderInLibrary(status(1234), { api });
  await openPopover(screen.getByRole('button', { name: '1,234 photos' }));
  await screen.getByRole('button', { exact: true, name: 'Pause' }).click();
  await expect.element(screen.getByRole('button', { exact: true, name: 'Pause' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: '1,234 photos' })).toBeVisible();
});

test('while the main process says background work is paused, the indicator and rows say so, and the button resumes it', async () => {
  const api = fakeAPI([]);
  const { screen } = await renderInLibrary(status(1234), { api });
  sendActivity(api, {
    ...IDLE_ACTIVITY,
    jobs: { ...IDLE_ACTIVITY.jobs, details: { running: 0, waiting: 40 } },
    walk: { found: 400, fullRead: false, looked: 100 },
  });
  sendBackgroundPaused(api, true);
  const indicator = screen.getByRole('button', { name: 'Paused: 1,234 photos' });
  await expect.element(indicator).toBeVisible();
  // It waits rather than spins.
  await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'false');
  const popover = await openPopover(indicator);
  expect(popover?.textContent).toContain('Background work paused');
  expect(popover?.textContent).toContain('FoldersPaused · 100 of 400');
  expect(popover?.textContent).toContain('Photo detailsPaused · 40 waiting');
  await screen.getByRole('button', { exact: true, name: 'Resume' }).click();
  expect(api.pauseBackgroundWork).toHaveBeenCalledWith(false);
  await expect.element(screen.getByRole('button', { exact: true, name: 'Pause' })).toBeVisible();
});
