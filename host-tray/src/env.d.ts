/// <reference types="electron-vite/node" />

import type { HostTrayAPI } from '#shared/ipc';

declare global {
  // oxlint-disable-next-line no-var -- Global declarations in TypeScript require `var`.
  var hostTray: HostTrayAPI;
}
