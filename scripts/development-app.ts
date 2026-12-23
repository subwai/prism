import electronPath from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// Development runs would otherwise show as Electron, with its icon, in the Dock, the menu bar and
// Activity Monitor. On macOS they run from a copy of Electron.app with the app's own name and icon,
// which electron-builder makes for packaged builds but neither Electron nor electron-vite offers in
// development. The main executable keeps its name: Electron reports itself as packaged unless it
// is called `Electron`. Other platforms take their names from the executable, so they run the
// stock one.

/** An app that can be run from a checkout. */
export interface DevelopmentApp {
  /** The macOS bundle ID, unlike the installed app's so that macOS keeps the two apart. */
  bundleId: string;
  /** Path to the icon macOS shows. */
  icon: string;
  /** The name macOS shows. */
  name: string;
}

export const PRISM: DevelopmentApp = {
  bundleId: 'com.subwai.prism.development',
  icon: fileURLToPath(import.meta.resolve('@prism/brand/icon-mac.png')),
  name: 'Prism',
};

export const PRISM_HOST: DevelopmentApp = {
  bundleId: 'com.subwai.prism.host.development',
  icon: fileURLToPath(import.meta.resolve('@prism/brand/host-icon-mac.png')),
  name: 'Prism Host',
};

// Electron finds its helpers by the bundle's name once no `Electron Helper` remains.
const HELPER = 'Electron Helper';
const ICON_SIZES = [16, 32, 128, 256, 512];
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'out/development');
const run = promisify(execFile);

// Sets each of `values` in the property list `file`, one at a time, as each rewrites the whole
// file.
async function setPlistValues(file: string, values: Record<string, string>): Promise<void> {
  for (const [key, value] of Object.entries(values)) {
    // oxlint-disable-next-line no-await-in-loop -- concurrent writes would race.
    await run('plutil', ['-replace', key, '-string', value, file]);
  }
}

// The `.icns` an app bundle needs, from the macOS icon electron-builder packages.
async function writeIcon({ icon, name }: DevelopmentApp, file: string): Promise<void> {
  const iconset = path.join(output, `${name}.iconset`);
  await mkdir(iconset, { recursive: true });
  await Promise.all(
    ICON_SIZES.flatMap((size) => [
      run('sips', [
        '-z',
        `${size}`,
        `${size}`,
        icon,
        '--out',
        path.join(iconset, `icon_${size}x${size}.png`),
      ]),
      run('sips', [
        '-z',
        `${size * 2}`,
        `${size * 2}`,
        icon,
        '--out',
        path.join(iconset, `icon_${size}x${size}@2x.png`),
      ]),
    ]),
  );
  await run('iconutil', ['--convert', 'icns', iconset, '--output', file]);
  await rm(iconset, { recursive: true });
}

// Renames Electron's helper apps after the app called `name`, inside and out.
async function renameHelpers(name: string, frameworks: string): Promise<void> {
  const helpers = (await readdir(frameworks)).filter((entry) => entry.startsWith(HELPER));
  await Promise.all(
    helpers.map(async (entry) => {
      const helper = path.basename(entry, '.app');
      const renamed = helper.replace(HELPER, `${name} Helper`);
      const contents = path.join(frameworks, `${renamed}.app`, 'Contents');
      await rename(path.join(frameworks, entry), path.join(frameworks, `${renamed}.app`));
      await rename(path.join(contents, 'MacOS', helper), path.join(contents, 'MacOS', renamed));
      await setPlistValues(path.join(contents, 'Info.plist'), {
        CFBundleExecutable: renamed,
        CFBundleName: renamed,
      });
    }),
  );
}

// Copies the Electron app at `source` to `bundle`, with the name and icon of `app`.
async function buildBundle(app: DevelopmentApp, source: string, bundle: string): Promise<void> {
  const contents = path.join(bundle, 'Contents');
  await rm(bundle, { force: true, recursive: true });
  await mkdir(output, { recursive: true });
  // A clone on APFS, so the copy costs no time or space.
  await cp(source, bundle, {
    mode: constants.COPYFILE_FICLONE,
    recursive: true,
    verbatimSymlinks: true,
  });
  await rm(path.join(contents, 'Resources/electron.icns'));
  await writeIcon(app, path.join(contents, 'Resources', `${app.name}.icns`));
  await setPlistValues(path.join(contents, 'Info.plist'), {
    CFBundleDisplayName: app.name,
    CFBundleIconFile: `${app.name}.icns`,
    CFBundleIdentifier: app.bundleId,
    CFBundleName: app.name,
  });
  await renameHelpers(app.name, path.join(contents, 'Frameworks'));
}

/**
 * The environment development runs launch Electron with. pnpm sets `NODE_OPTIONS` to an `--import`
 * hook for its own scripts, which Electron does not need. The renamed helpers count as packaged,
 * so utility processes would ignore it and log that `NODE_OPTIONS` are not supported.
 */
export function developmentEnvironment(): NodeJS.ProcessEnv {
  return { ...process.env, NODE_OPTIONS: undefined };
}

/** The executable development runs of `app` launch: Electron's own, or on macOS a copy named after it. */
export async function developmentExecutable(app: DevelopmentApp): Promise<string> {
  const executable = electronPath as unknown as string;
  if (process.platform !== 'darwin') {
    return executable;
  }
  const source = path.resolve(executable, '../../..');
  const bundle = path.join(output, `${app.name}.app`);
  // Records what the bundle was made from, so it is only made again when that changes.
  const stamp = path.join(output, `${app.name}.stamp`);
  const key = createHash('sha256')
    .update(source)
    .update(await readFile(path.join(source, 'Contents/Info.plist')))
    .update(await readFile(app.icon))
    .update(await readFile(import.meta.filename))
    .digest('hex');
  const built = await readFile(stamp, 'utf8').catch(() => '');
  if (built !== key) {
    await buildBundle(app, source, bundle);
    await writeFile(stamp, key);
  }
  return path.join(bundle, 'Contents/MacOS', path.basename(executable));
}
