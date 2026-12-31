import type { PhotoRoot } from '@prism/shared';

/** Whether `root` is served by a paired Prism Host rather than a local or SMB folder. */
export function isHostLibrary(root: Pick<PhotoRoot, 'source'>): boolean {
  return root.source?.kind === 'host';
}
