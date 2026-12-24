import type { SortOrder } from '#data/entries';
import { FILTER_FIELDS, type PhotoFilter, photoFilter, SUGGESTING } from '#data/filters';
import { searchText, sortOrder, viewDepth } from '#data/urls';
import type { ViewDepth } from '@prism/shared';
import { useLayoutEffect } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';

/** The search parameter that holds what the view is filtered to. */
const SEARCH = 'q';

/** Marks the history entry a preview or sheet opened, so closing it goes back to where it was. */
interface PreviewOpened {
  previewOpened: true;
}

function isOpenedInHistory(state: unknown): state is PreviewOpened {
  return typeof state === 'object' && state !== null && 'previewOpened' in state;
}

/**
 * Changes to the URL's search parameters: a list replaces every value of its parameter, and an
 * empty value removes it.
 */
export type ParamChanges = Record<string, string | string[] | null>;

function applyChanges(params: URLSearchParams, changes: ParamChanges) {
  const next = new URLSearchParams(params);
  for (const [name, value] of Object.entries(changes)) {
    if (Array.isArray(value)) {
      next.delete(name);
      for (const item of value) {
        next.append(name, item);
      }
    } else if (value) {
      next.set(name, value);
    } else {
      next.delete(name);
    }
  }
  return next;
}

/** Commit signature matching React Router's `setSearchParams`. */
type CommitSearchParams = (
  updater: (rendered: URLSearchParams) => URLSearchParams,
  options: { preventScrollReset: boolean; replace: boolean; state: unknown },
) => void;

/**
 * Batches URL search-parameter changes made in the same task, and remembers the last search
 * asked from a history entry so a follow-up batch before React Router renders does not undo it.
 */
export function createViewParamBatcher() {
  // Changes made in the same task, which apply together. React Router applies each change to the
  // URL as it last rendered, so of two made at once, such as choosing a filter and clearing the
  // text that found it, only the last would stick.
  let pendingBatch: { changes: ParamChanges; push: boolean; state: unknown } | null = null;
  // The search the last batch asked for, and the history entry the window showed as it asked.
  // React Router hands a change the URL as it last rendered, so a batch made in a later task,
  // before the URL of the one before it has rendered, would undo that one: on a busy machine, the
  // search field taking focus asks for `suggest`, and the key typed next asked for the text
  // without it. Such a batch starts from what was asked instead. It is forgotten once the window
  // shows another entry, so going Back to the same entry starts from that entry's URL.
  let lastAsked: { fromKey: string; search: string } | null = null;

  /** The search a batch asked from `fromKey` starts from: `rendered`, or what was asked. */
  function searchToChange(fromKey: string, rendered: URLSearchParams) {
    return lastAsked?.fromKey === fromKey ? new URLSearchParams(lastAsked.search) : rendered;
  }

  return {
    /** Forgets what was asked from a previous history entry once navigation moves on. */
    forgetIfMoved(locationKey: string) {
      if (lastAsked && lastAsked.fromKey !== locationKey) {
        lastAsked = null;
      }
    },
    /**
     * The search the changes asked so far will leave, from the entry `fromKey` showing `rendered`:
     * what was last asked, with the batch still being gathered applied on top.
     */
    searchAsAsked(fromKey: string, rendered: URLSearchParams) {
      const asked = searchToChange(fromKey, rendered);
      return pendingBatch ? applyChanges(asked, pendingBatch.changes) : asked;
    },
    /** Queues `changes` to commit at the end of the current microtask. */
    update({
      changes,
      commit,
      fromKey,
      initialState,
      push = false,
      state,
    }: {
      changes: ParamChanges;
      commit: CommitSearchParams;
      fromKey: string;
      initialState: unknown;
      push?: boolean;
      state?: unknown;
    }) {
      if (pendingBatch) {
        Object.assign(pendingBatch.changes, changes);
        pendingBatch.push ||= push;
        pendingBatch.state = state ?? pendingBatch.state;
        return;
      }
      const batch = { changes: { ...changes }, push, state: state ?? initialState };
      pendingBatch = batch;
      queueMicrotask(() => {
        pendingBatch = null;
        commit(
          (rendered) => {
            const next = applyChanges(searchToChange(fromKey, rendered), batch.changes);
            lastAsked = { fromKey, search: next.toString() };
            return next;
          },
          { preventScrollReset: true, replace: !batch.push, state: batch.state },
        );
      });
    },
  };
}

const batcher = createViewParamBatcher();

/**
 * The view as the URL holds it, and ways to change it: what a search and filters let through of the
 * folder, how it sorts, which entry is previewed, as whose cover, and whether a slideshow runs.
 * Opening a preview is a step in history, so Back closes it; every other change replaces the
 * current step.
 */
export function useViewParams() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  // The history state stays as it is, unless a change in the batch, such as opening a preview,
  // sets its own.
  function update(
    changes: ParamChanges,
    { push = false, state }: { push?: boolean; state?: unknown } = {},
  ) {
    batcher.update({
      changes,
      commit: setParams,
      fromKey: location.key,
      initialState: location.state as unknown,
      push,
      state,
    });
  }
  // What was asked from an entry the window has left no longer holds; see `lastAsked`. A layout
  // effect, so it is forgotten before anything the new entry shows can make a change.
  useLayoutEffect(() => {
    batcher.forgetIfMoved(location.key);
  }, [location.key]);
  const preview = params.get('preview');
  const cover = params.get('cover');
  const slideshow = params.has('slideshow');
  const trash = params.has('trash');
  return {
    closePreview() {
      if (isOpenedInHistory(location.state)) {
        navigate(-1);
      } else {
        update({ cover: null, preview: null, slideshow: null });
      }
    },
    /** Closes the plan to move the view's matches to the Trash. */
    closeTrash() {
      if (isOpenedInHistory(location.state)) {
        navigate(-1);
      } else {
        update({ trash: null });
      }
    },
    /** The folder whose cover the preview shows, if it shows one. */
    cover,
    /** How deep the view looks into its folder. */
    depth: viewDepth(params),
    descending: params.get('order') === 'desc',
    /** What the view is filtered to. */
    filter: photoFilter(params),
    /**
     * Opens a preview of `id`, with a slideshow running if `play`, or as the cover of the
     * folder `coverOf`.
     */
    openPreview(id: string, { play = false, coverOf = null as string | null } = {}) {
      const state: PreviewOpened = { previewOpened: true };
      update({ cover: coverOf, preview: id, slideshow: play ? '1' : null }, { push: true, state });
    },
    /** Opens the plan to move the view's matches to the Trash, which Back closes. */
    openTrash() {
      const state: PreviewOpened = { previewOpened: true };
      update({ preview: null, trash: '1' }, { push: true, state });
    },
    params,
    preview,
    search: searchText(params),
    /** Shows what is in the folder itself, or with `deep`, every photo and video inside it. */
    setDepth: (depth: ViewDepth) => update({ depth: depth === 'deep' ? 'deep' : null }),
    /** Filters the view to the photos `filter` lets through. */
    setFilter: (filter: PhotoFilter) =>
      update(Object.fromEntries(FILTER_FIELDS.map((field) => [field, filter[field]]))),
    setSearch: (value: string) => update({ [SEARCH]: value }),
    setSlideshow: (running: boolean) => update({ slideshow: running ? '1' : null }),
    setSort: (value: SortOrder) => update({ sort: value }),
    /** Moves the open preview to `id`, as browsing inside it does. */
    showPreview: (id: string) => update({ cover: null, preview: id }),
    slideshow,
    sort: sortOrder(params),
    /** Has the worker read soon what filters the search can suggest, while `suggesting`. */
    suggestFilters(suggesting: boolean) {
      // Compared with the URL as asked, not as rendered. Clicking the suggestions outside one
      // hands focus to the list and straight back to the field, and on a busy machine that is
      // before the URL that left the field has rendered. The rendered URL would still say the
      // field is in use, so taking it again would ask for nothing, and it would stay without.
      if (batcher.searchAsAsked(location.key, params).has(SUGGESTING) !== suggesting) {
        update({ [SUGGESTING]: suggesting ? '1' : null });
      }
    },
    /** Whether the search field is in use, so it suggests filters. */
    suggesting: params.has(SUGGESTING),
    /** Switches between what is in the folder itself and everything inside it. */
    toggleDepth: () => update({ depth: viewDepth(params) === 'deep' ? null : 'deep' }),
    toggleOrder: () => update({ order: params.get('order') === 'desc' ? 'asc' : 'desc' }),
    /** Whether the plan to move the view's matches to the Trash is open. */
    trash,
  };
}
