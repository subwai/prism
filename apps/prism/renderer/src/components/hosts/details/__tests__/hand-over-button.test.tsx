import { fakeHandOver } from '#components/__tests__/fake-hand-over';
import { renderInLibrary } from '#components/__tests__/render';
import { HandOverButton } from '#components/hosts/details/hand-over-button';
import { expect, test } from 'vitest';

test('an owner hands a catalog over in either direction, or sees why it cannot start', async () => {
  const handOver = fakeHandOver({ kind: 'started' });
  const { screen } = await renderInLibrary(
    <>
      <HandOverButton hostId="host-win" direction="to-host" />
      <HandOverButton hostId="host-win" direction="from-host" />
    </>,
    { handOver },
  );

  await screen.getByRole('button', { name: 'Hand Over to Host…' }).click();
  expect(handOver.startToHost).toHaveBeenCalledWith('host-win');
  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('Handing over. The activity panel shows how far it has got.');

  handOver.startFromHost.mockResolvedValueOnce({ kind: 'no-host-catalog' });
  await screen.getByRole('button', { name: 'Hand Over to Share…' }).click();
  expect(handOver.startFromHost).toHaveBeenCalledWith('host-win');
  await expect
    .element(screen.getByRole('status').last())
    .toHaveTextContent('This Mac has no copy of the host’s catalog yet. Open its library first.');
});
