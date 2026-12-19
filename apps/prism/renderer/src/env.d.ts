import type { AppAPI, MainProcessAPI } from '@prism/shared';

declare global {
  /** Everything the window can ask of the app, which `entry.client.tsx` puts together. */
  var app: AppAPI;
  /** What the preload gives the page from the main process; see `appAPI`. */
  var mainProcess: MainProcessAPI;
}
