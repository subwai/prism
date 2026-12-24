import {
  keepPreviousData,
  type QueryKey,
  useQuery,
  type UseSuspenseQueryOptions,
} from '@tanstack/react-query';
import type { ReactNode } from 'react';

interface QueryValueProps<Value, Key extends QueryKey> {
  query: UseSuspenseQueryOptions<Value, Error, Value, Key>;
  /** Called without a value until it first arrives. */
  children: (value?: Value) => ReactNode;
}

/**
 * Renders a query's data, or `undefined` until it first arrives. Once there, it stays on
 * screen while a change or refresh reads it again. Uses `useQuery` with `keepPreviousData`
 * rather than `<Suspense>` so fast local reads appear immediately without React's 300 ms
 * Suspense reveal throttle.
 */
export function QueryValue<Value, Key extends QueryKey>({
  query,
  children,
}: QueryValueProps<Value, Key>) {
  const { data } = useQuery({ ...query, placeholderData: keepPreviousData });
  return children(data);
}
