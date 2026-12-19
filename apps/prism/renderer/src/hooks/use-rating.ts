import { type Rating, RATINGS, toggleRating } from '#data/edits/ratings';
import { isReadOnlyLibrary, readOnlyReason } from '#data/hosts/host-media-urls';
import { useLibrary, useShownEntry } from '#hooks/use-library';
import type { Command } from '@prism/keybindings';
import type { PhotoEntry, RateResult } from '@prism/shared';
import { useState } from 'react';
import { useFetcher } from 'react-router';

/** Stands in for an entry not known yet, which nothing rates. */
const NONE: PhotoEntry = { id: '', kind: 'file', name: '', parentId: '' };

/**
 * Rating `entry`, through the library's action. A rating chosen shows at once wherever the
 * entry is, from the library's pending edits, while it is written. Every place that rates the
 * same entry shares the one fetcher, so each says why a rating did not take. Choosing the stars
 * it is rated takes its rating away. On read-only libraries, rating commands explain why edits
 * are blocked instead of failing on the worker.
 */
export function useRating(entry: PhotoEntry | null | undefined) {
  const library = useLibrary();
  const readOnly = isReadOnlyLibrary(library.root);
  const fetcher = useFetcher<RateResult>({ key: `rate:${entry?.id ?? ''}` });
  const [readOnlyNoticeFor, setReadOnlyNoticeFor] = useState<string | null>(null);
  const shown = useShownEntry(entry ?? NONE);
  const rating = entry ? shown.rating : undefined;
  function rate(stars: Rating | null) {
    if (!entry) {
      return;
    }
    if (readOnly) {
      setReadOnlyNoticeFor(entry.id);
      return;
    }
    fetcher
      .submit(
        { entryId: entry.id, intent: 'rate', rating: stars ?? '' },
        { action: '/library', method: 'post' },
      )
      .catch(() => null);
  }
  const choose = (stars: Rating) => rate(toggleRating(rating, stars));
  const clear = () => {
    if (rating !== undefined) {
      rate(null);
    }
  };
  const commands: Partial<Record<Command, () => void>> = { unrate: clear };
  for (const stars of RATINGS) {
    commands[`rate${stars}`] = () => choose(stars);
  }
  const readOnlyError =
    readOnly && entry && readOnlyNoticeFor === entry.id ? readOnlyReason(library.root) : undefined;
  return {
    choose,
    clear,
    /** The rating commands' handlers, for `useCommands`. */
    commands,
    /** Why the last rating did not take. */
    error: readOnlyError ?? (fetcher.data?.kind === 'failed' ? fetcher.data.error : undefined),
    rating,
    readOnly,
  };
}
