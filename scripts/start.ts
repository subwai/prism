import { PRISM } from './development-app.ts';
import { openProductionBuild } from './electron-start.ts';

await openProductionBuild(PRISM, '.');
