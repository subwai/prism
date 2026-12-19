import { renderInLibrary } from '#components/__tests__/render';
import { Toolbar } from '#components/gallery/toolbar';
import { fakeAPI } from '#data/__tests__/fixtures';
import { folderSpec } from '#data/urls';
import { useLibrary } from '#hooks/use-library';
import type { ViewFacets } from '@prism/shared';
import { Suspense, use } from 'react';
import { useSearchParams } from 'react-router';

// What the toolbar's tests share: a toolbar of the root's view, and the URL it changes.

/** No file says what a site counted of it. */
export const NO_SITE_COUNTS = { approval: [], likes: [], likesPerView: [], views: [] };

/** What the worker counts of two photos by different cameras. */
export const FACETS: ViewFacets = {
  fields: {
    camera: [
      { count: 1, value: 'Canon EOS R5' },
      { count: 1, value: 'FUJIFILM X-T5' },
    ],
    format: [{ count: 2, value: 'Photo' }],
    lens: [],
    rating: [],
    tag: [],
    ...NO_SITE_COUNTS,
  },
  unread: 0,
};

/** The toolbar of a view of the root, once it has opened. */
export function ViewToolbar({ onRefresh }: { onRefresh?: () => void }) {
  const library = useLibrary();
  const view = use(library.view(folderSpec('.')));
  return (
    <Toolbar
      trail={[{ id: '.', name: 'Pictures' }]}
      mode="grid"
      view={view}
      refreshes={0}
      onRefresh={onRefresh}
    />
  );
}

/**
 * The URL's search parameters, to see what the toolbar changed. Found by test ID: while
 * suggestions are open, the combobox hides the rest of the page from queries by role.
 */
export function Params() {
  const [params] = useSearchParams();
  return <output data-testid="params">{params.toString()}</output>;
}

export function renderToolbar(
  facets = FACETS,
  options: Parameters<typeof renderInLibrary>[1] = {},
) {
  const api = fakeAPI();
  api.viewFacets.mockResolvedValue(facets);
  return renderInLibrary(
    <Suspense>
      <ViewToolbar onRefresh={() => null} />
      <Params />
    </Suspense>,
    { api, width: 1400, ...options },
  );
}
