import { ratingFilterLabel, ratingFilterSection } from '#data/edits/ratings';
import { SITE_COUNT_LABELS, SITE_COUNT_MINIMUM_LABELS } from '#data/site-counts';
import type { TokenGroup } from '@prism/design-system';
import {
  FILTER_FIELDS,
  type FilterChoice,
  type FilterField,
  offeredFilterValues,
  type PhotoFilter,
} from '@prism/shared';

export { FILTER_FIELDS, type FilterField, type PhotoFilter } from '@prism/shared';

/**
 * The search parameter set while the search field is in use, so the worker reads the EXIF
 * details its suggestions offer soon, before any filter applies to the view.
 */
export const SUGGESTING = 'suggest';

/**
 * The values of `field` that `params` hold, as its repeated parameter. Of a field that offers a
 * fixed set, such as ratings, a value the worker would not know, as a link from before they
 * changed could hold, is left out rather than failing the view.
 */
function valuesOf(params: URLSearchParams, field: FilterField) {
  const offered = offeredFilterValues(field);
  const values = params.getAll(field);
  return offered ? values.filter((value) => offered.includes(value)) : values;
}

/** The view's filters as `params` hold them. */
export function photoFilter(params: URLSearchParams): PhotoFilter {
  return Object.fromEntries(
    FILTER_FIELDS.map((field) => [field, valuesOf(params, field)]),
  ) as PhotoFilter;
}

/** Whether `filter` filters anything: with nothing chosen it leaves the view as it is. */
export function filtersAnything(filter: PhotoFilter | null): filter is PhotoFilter {
  return filter !== null && FILTER_FIELDS.some((field) => filter[field].length > 0);
}

const FILTER_LABELS: Record<FilterField, string> = {
  ...SITE_COUNT_LABELS,
  camera: 'Camera',
  format: 'Format',
  lens: 'Lens',
  rating: 'Rating',
  tag: 'Tag',
};

/** How each field's values read, where they are not shown as they are. */
const FILTER_VALUE_LABELS: Partial<Record<FilterField, (value: string) => string>> = {
  ...SITE_COUNT_MINIMUM_LABELS,
  rating: ratingFilterLabel,
};

/** A site count's filter offers minimums, as a section of their own. */
const atLeast = () => 'At least';

/** The sections a field's values are listed in, for fields that have them. */
const FILTER_SECTIONS: Partial<Record<FilterField, (value: string) => string | undefined>> = {
  approval: atLeast,
  likes: atLeast,
  likesPerView: atLeast,
  rating: ratingFilterSection,
  views: atLeast,
};

/** What the search field offers of `field`: its `values`, labelled as everywhere they are. */
export function filterGroup(field: FilterField, values: FilterChoice[]): TokenGroup {
  return {
    field,
    format: FILTER_VALUE_LABELS[field],
    label: FILTER_LABELS[field],
    section: FILTER_SECTIONS[field],
    values,
  };
}
