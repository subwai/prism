import { renderInLibrary } from '#components/__tests__/render';
import { FACETS, Params, ViewToolbar } from '#components/gallery/__tests__/toolbar-fixtures';
import { fakeAPI } from '#data/__tests__/fixtures';
import { Suspense } from 'react';
import { type NavigateFunction, useNavigate } from 'react-router';
import { expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';

/** Hands the test React Router's `navigate`, to step through history as Back and Forward do. */
function History({ onReady }: { onReady: (navigate: NavigateFunction) => void }) {
  onReady(useNavigate());
  return null;
}

test('a filter chosen in the search field keeps it in use, after Back took that out of the URL', async () => {
  const api = fakeAPI();
  api.viewFacets.mockResolvedValue(FACETS);
  const history: { navigate?: NavigateFunction } = {};
  const { screen } = await renderInLibrary(
    <Suspense>
      <ViewToolbar />
      <Params />
      <History
        onReady={(navigate) => {
          history.navigate = navigate;
        }}
      />
    </Suspense>,
    { api, width: 1400 },
  );
  const output = screen.getByTestId('params');
  const params = () => expect.poll(() => output.element().textContent);
  const search = screen.getByRole('combobox', { name: 'Search current view' });
  // A step in history to go back from, as opening another folder makes.
  await history.navigate?.('/?');
  (search.element() as HTMLInputElement).focus();
  await userEvent.keyboard('canon');
  await params().toBe('suggest=1&q=canon');
  // Back, as ⌘[ goes while the field has focus, to a step that never used it.
  await history.navigate?.(-1);
  await params().toBe('');
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard('canon');
  await expect.element(screen.getByRole('option', { name: /Canon EOS R5/u })).toBeVisible();
  await userEvent.keyboard('{Enter}');
  await params().toBe('suggest=1&camera=Canon+EOS+R5');
});
