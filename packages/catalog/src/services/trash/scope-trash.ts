import { planViewTrash } from '#services/trash/view-trash';
import type { ViewSources } from '#services/views/catalog-views';
import { ViewOrders } from '#services/views/view-orders';
import type { TrashChoices, TrashPlan, ViewSpec } from '@prism/shared';

/**
 * What moving the entries `spec` shows to the Trash would move, as `choices` decide, worked out
 * once from the catalog as it is now, with no open view.
 *
 * Prism Host uses it to check a Trash note: it has no window, so no views' thread, and it plans a
 * note's scope again only once per note. Making the scope's order costs what opening the same
 * view does: about half a second for a whole library of 2M entries, on the thread that calls it.
 */
export function planScopeTrash(
  sources: ViewSources,
  { spec, choices }: { spec: ViewSpec; choices: TrashChoices },
): TrashPlan {
  const { entries } = new ViewOrders(sources).make(spec, 0);
  return planViewTrash(sources, spec.directoryId, entries, choices);
}
