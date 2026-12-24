import type { FollowedValue } from '@prism/shared';
import { useSyncExternalStore } from 'react';

/** The latest of `followed`, which is followed while a component shows it. */
export function useFollowedValue<Value>(followed: FollowedValue<Value>): Value {
  return usePartOfFollowedValue(followed, (value) => value);
}

/**
 * What `pick` takes from the latest of `followed`. The component renders again only when that
 * part changes, not with every change of the whole, so `pick` returns a plain value or an object
 * that stays the same.
 */
export function usePartOfFollowedValue<Value, Part>(
  followed: FollowedValue<Value>,
  pick: (value: Value) => Part,
): Part {
  return useSyncExternalStore(
    followed.subscribe,
    () => pick(followed.current),
    // The build prerenders the page, before anything is followed.
    () => pick(followed.initial),
  );
}
