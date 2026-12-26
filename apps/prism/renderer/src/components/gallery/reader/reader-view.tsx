import { EmptyCollection, type GalleryData, GalleryFrame } from '#components/gallery/gallery-frame';
import { Pages } from '#components/gallery/reader/pages';
import { useLayoutPreference } from '#data/preferences/layout-preferences';
import { useViewEntries, useViewState } from '#hooks/use-view';
import { useState } from 'react';

/**
 * A folder's photos, or with subfolders included every photo inside it, but no videos, one
 * below the other to read through as a comic or a scanned book, with no selection: the status
 * bar names the page at the top.
 */
export function ReaderView({ data }: { data: GalleryData }) {
  const { view } = data;
  const state = useViewState(view);
  const [fit, setFit] = useLayoutPreference('readerFit');
  const [page, setPage] = useState(0);
  const at = useViewEntries(view, page, page + 1);
  return (
    <GalleryFrame data={data} mode="reader" selected={at(page) ?? null}>
      {state.count > 0 ? (
        <Pages view={view} fit={fit} onFitChange={setFit} onPage={setPage} />
      ) : (
        <EmptyCollection loading={state.loading} mode="reader" trail={data.trail} />
      )}
    </GalleryFrame>
  );
}
