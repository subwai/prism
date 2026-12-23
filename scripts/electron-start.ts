import {
  type DevelopmentApp,
  developmentEnvironment,
  developmentExecutable,
} from './development-app.ts';
import { spawn } from 'node:child_process';

/** Opens the production build of `app` at `entry`, in the same Electron as its dev runner. */
export async function openProductionBuild(app: DevelopmentApp, entry: string): Promise<void> {
  const child = spawn(await developmentExecutable(app), [entry], {
    env: developmentEnvironment(),
    stdio: 'inherit',
  });
  child.once('exit', (code) => {
    process.exitCode = code ?? 1;
  });
}
