import { FACETS, renderToolbar } from '#components/gallery/__tests__/toolbar-fixtures';
import type { ViewFacets } from '@prism/shared';
import { expect, test } from 'vitest';

/** What the worker counts of a folder where sites counted some photos' views. */
const VIEWED: ViewFacets = {
  ...FACETS,
  fields: {
    ...FACETS.fields,
    views: [
      { count: 1, value: '100000' },
      { count: 3, value: '10000' },
    ],
  },
};

test('views filter by at least as many as a site counted, which typing ">=" finds', async () => {
  const { screen } = await renderToolbar(VIEWED);
  const output = screen.getByTestId('params');
  const search = screen.getByRole('combobox', { name: 'Search current view' });
  await search.click();
  await screen.getByRole('option', { name: /^Views/u }).click();
  const least = screen.getByRole('group', { name: 'At least' });
  await expect.element(least.getByRole('option', { name: /≥ 100,000 views/u })).toBeVisible();
  await search.fill('>=10,000');
  await screen.getByRole('option', { name: /≥ 10,000 views/u }).click();
  await expect.poll(() => output.element().textContent).toMatch(/views=10000$/u);
  await expect
    .element(screen.getByRole('button', { name: 'Remove Views: ≥ 10,000 views' }))
    .toBeVisible();
});

test('the sort offers what a site counted of each file', async () => {
  const { screen } = await renderToolbar();
  const output = screen.getByTestId('params');
  const sort = screen.getByRole('combobox', { name: 'Sort by' });
  for (const label of ['Likes', 'Views', 'Approval', 'Likes per View']) {
    await expect
      .element(sort.getByRole('option', { exact: true, name: label }))
      .toBeInTheDocument();
  }
  await sort.selectOptions('likesPerView');
  await expect.poll(() => output.element().textContent).toMatch(/sort=likesPerView/u);
});
