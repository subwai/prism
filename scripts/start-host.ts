import { PRISM_HOST } from './development-app.ts';
import { openProductionBuild } from './electron-start.ts';

await openProductionBuild(PRISM_HOST, 'out/host-desktop/main/index.js');
