import { planScopeTrash } from '#services/trash/scope-trash';
import type { ViewSources } from '#services/views/catalog-views';
import type { TrashChoices, TrashPlan, ViewSpec } from '@prism/shared';

/**
 * Plans a Trash scope with no open view, as Prism Host does to check a Trash note. It is answered
 * on the writer's thread, not the reader's, as the reader serves clients' reads, such as the
 * change feed, which must never wait behind it. Writes wait instead; on a host they are background
 * work. Measured on a copy of a 1.89M-entry catalog at a load average of about 4: a folder of 361
 * entries took 20 ms, and the whole library 15 s, while 2,435 reads on the reader took at most
 * 0.5 ms. The cost grows with what the scope holds, as planning reads every entry in it.
 */
export interface TrashScopePlannerAPI {
  /** What moving the entries `spec` shows to the Trash would move, as `choices` decide. */
  scopeTrashPlan: (spec: ViewSpec, choices: TrashChoices) => TrashPlan;
}

/** The methods the planner answers on the writer's thread, rather than the writer itself. */
export const PLANNER_METHODS: ReadonlySet<string> = new Set<keyof TrashScopePlannerAPI>([
  'scopeTrashPlan',
]);

/** The planner of the library whose catalog `sources` reads. */
export function trashScopePlanner(sources: ViewSources): TrashScopePlannerAPI {
  return { scopeTrashPlan: (spec, choices) => planScopeTrash(sources, { choices, spec }) };
}
