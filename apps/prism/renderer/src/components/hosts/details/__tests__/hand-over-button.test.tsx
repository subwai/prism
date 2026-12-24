import { fakeHandOver } from '#components/__tests__/fake-hand-over';
import { renderInLibrary } from '#components/__tests__/render';
import { HandOverButton } from '#components/hosts/details/hand-over-button';
import { expect, test } from 'vitest';

test('an owner hands the catalog over, and hears where to follow it', async () => {
  const handOver = fakeHandOver({ kind: 'started' });
  const { screen } = await renderInLibrary(
    <HandOverButton hostId="host-win" direction="to-host" />,
    { handOver },
  );
  await screen.getByRole('button', { name: 'Hand Over to Host…' }).click();
  expect(handOver.startToHost).toHaveBeenCalledWith('host-win');
  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('Handing over. The activity panel shows how far it has got.');
});

test('a share folder this Mac has no catalog of is named, so the owner can open it first', async () => {
  const handOver = fakeHandOver({ folder: '/Volumes/photos', kind: 'no-catalog' });
  const { screen } = await renderInLibrary(
    <HandOverButton hostId="host-win" direction="to-host" />,
    { handOver },
  );
  await screen.getByRole('button', { name: 'Hand Over to Host…' }).click();
  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('This Mac has no catalog of “/Volumes/photos”. Open that folder first.');
});

test('closing the folder dialog says nothing', async () => {
  const handOver = fakeHandOver({ kind: 'cancelled' });
  const { screen } = await renderInLibrary(
    <HandOverButton hostId="host-win" direction="to-host" />,
    { handOver },
  );
  await screen.getByRole('button', { name: 'Hand Over to Host…' }).click();
  await expect.poll(() => handOver.startToHost.mock.calls.length).toBe(1);
  expect(screen.getByRole('status').query()).toBeNull();
});

test('an owner hands the host’s catalog to the share’s', async () => {
  const handOver = fakeHandOver({ kind: 'started' });
  const { screen } = await renderInLibrary(
    <HandOverButton hostId="host-win" direction="from-host" />,
    { handOver },
  );
  await screen.getByRole('button', { name: 'Hand Over to Share…' }).click();
  expect(handOver.startFromHost).toHaveBeenCalledWith('host-win');
  expect(handOver.startToHost).not.toHaveBeenCalled();
});

test('a host whose catalog this Mac has no copy of says to open its library first', async () => {
  const handOver = fakeHandOver({ kind: 'no-host-catalog' });
  const { screen } = await renderInLibrary(
    <HandOverButton hostId="host-win" direction="from-host" />,
    { handOver },
  );
  await screen.getByRole('button', { name: 'Hand Over to Share…' }).click();
  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('This Mac has no copy of the host’s catalog yet. Open its library first.');
});
