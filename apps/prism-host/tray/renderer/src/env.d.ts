import type { HostTrayAPI } from '@prism/host-tray-shared';

declare global {
  // oxlint-disable-next-line no-var -- Global declarations in TypeScript require `var`.
  var hostTray: HostTrayAPI;
}
