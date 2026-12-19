import { renderInLibrary } from '#components/__tests__/render';
import { fakeAPI } from '#data/__tests__/fixtures';
import { folderSpec } from '#data/urls';
import { useBrowsing } from '#hooks/use-browsing';
import { useLibrary } from '#hooks/use-library';
import type { PhotoEntry } from '@prism/shared';
import { Suspense, use, useState } from 'react';
import { expect, test } from 'vitest';

const photo = (name: string): PhotoEntry => ({ id: name, kind: 'image', name, parentId: '.' });
const first = photo('a.jpg');
const entries = [first, photo('b.jpg'), photo('c.jpg'), photo('d.jpg')];

/** Browses the root's photos from the first, stepping twice in one task, as a busy window does. */
function Browser() {
  const library = useLibrary();
  const view = use(library.view({ ...folderSpec('.'), show: 'images' }));
  const [selected, setSelected] = useState(first);
  const browsing = useBrowsing(view, selected, setSelected);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          browsing.step?.(1);
          browsing.step?.(1);
        }}
      >
        Twice
      </button>
      <output data-testid="selected">{`${selected.name} at ${browsing.index}`}</output>
    </>
  );
}

test('steps taken before the last one shows go on from it', async () => {
  const { screen } = await renderInLibrary(
    <Suspense>
      <Browser />
    </Suspense>,
    { api: fakeAPI(entries) },
  );
  const selected = screen.getByTestId('selected');
  await expect.element(selected).toHaveTextContent('a.jpg at 0');
  await screen.getByRole('button', { name: 'Twice' }).click();
  await expect.element(selected).toHaveTextContent('c.jpg at 2');
});

/**
 * Browses the root's photos from the first, one step a click, but shows what a step selects
 * only when asked, oldest first, as a busy window shows them late and in turn.
 */
function SlowBrowser() {
  const library = useLibrary();
  const view = use(library.view({ ...folderSpec('.'), show: 'images' }));
  const [selected, setSelected] = useState(first);
  const [waiting, setWaiting] = useState<PhotoEntry[]>([]);
  const browsing = useBrowsing(view, selected, (entry) => setWaiting((all) => [...all, entry]));
  return (
    <>
      <button type="button" onClick={() => browsing.step?.(1)}>
        Step
      </button>
      <button
        type="button"
        onClick={() => {
          const [next, ...rest] = waiting;
          if (next) {
            setSelected(next);
            setWaiting(rest);
          }
        }}
      >
        Show
      </button>
      <output data-testid="waiting">{waiting.map((entry) => entry.name).join(' ')}</output>
      <output data-testid="selected">{`${selected.name} at ${browsing.index}`}</output>
    </>
  );
}

test('a step goes on from the last one even while an earlier one is showing', async () => {
  const { screen } = await renderInLibrary(
    <Suspense>
      <SlowBrowser />
    </Suspense>,
    { api: fakeAPI(entries) },
  );
  const step = screen.getByRole('button', { name: 'Step' });
  const show = screen.getByRole('button', { name: 'Show' });
  const waiting = screen.getByTestId('waiting');
  const selected = screen.getByTestId('selected');
  await expect.element(selected).toHaveTextContent('a.jpg at 0');
  await step.click();
  await expect.element(waiting).toHaveTextContent('b.jpg');
  await step.click();
  await expect.element(waiting).toHaveTextContent('b.jpg c.jpg');
  // The first step shows, but not yet the second.
  await show.click();
  await expect.element(selected).toHaveTextContent('b.jpg at 1');
  await step.click();
  await expect.element(waiting).toHaveTextContent('c.jpg d.jpg');
  await show.click();
  await show.click();
  await expect.element(selected).toHaveTextContent('d.jpg at 3');
});
