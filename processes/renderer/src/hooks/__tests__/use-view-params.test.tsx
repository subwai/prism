import { renderInLibrary } from '#components/__tests__/render';
import { useViewParams } from '#hooks/use-view-params';
import { expect, test } from 'vitest';

/** Opens a preview and searches in one task, as choosing something can, then closes it. */
function Controls() {
  const view = useViewParams();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          view.openPreview('beach.jpg');
          view.setSearch('beach');
        }}
      >
        Open
      </button>
      <button type="button" onClick={() => view.closePreview()}>
        Close
      </button>
      <output data-testid="params">{view.params.toString()}</output>
    </>
  );
}

test('a preview opened together with another change still closes by going back', async () => {
  const { screen } = await renderInLibrary(<Controls />);
  const params = screen.getByTestId('params');
  await screen.getByRole('button', { name: 'Open' }).click();
  await expect.element(params).toHaveTextContent('preview=beach.jpg&q=beach');
  await screen.getByRole('button', { name: 'Close' }).click();
  // Back to before the preview opened, rather than the preview cleared from a step of its own.
  await expect.element(params).toBeEmptyDOMElement();
});

/** Two changes the user makes one after the other: using the search field, then searching. */
function SuggestThenSearch() {
  const view = useViewParams();
  return (
    <>
      <button type="button" onClick={() => view.suggestFilters(true)}>
        Suggest
      </button>
      <button type="button" onClick={() => view.setSearch('beach')}>
        Search
      </button>
      <output data-testid="params">{view.params.toString()}</output>
    </>
  );
}

test('a change made before the last one reaches the URL keeps that one too', async () => {
  // Holds every navigation until released, as a busy machine can for longer than a click.
  const held = Promise.withResolvers<null>();
  const { screen } = await renderInLibrary(<SuggestThenSearch />, {
    loader: ({ request }) => (new URL(request.url).search ? held.promise : Promise.resolve(null)),
  });
  const params = screen.getByTestId('params');
  await screen.getByRole('button', { name: 'Suggest' }).click();
  await screen.getByRole('button', { name: 'Search' }).click();
  held.resolve(null);
  await expect.element(params).toHaveTextContent('suggest=1&q=beach');
});
