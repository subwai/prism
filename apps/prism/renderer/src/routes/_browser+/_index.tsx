import { AppMenuButton } from '#components/app-menu-button';
import { StartScreenHosts } from '#components/hosts/start-screen-hosts';
import { requireLibrary, restoreLibrary } from '#data/session/current-library';
import { openingURL } from '#data/views/last-view';
import { Button, PrismMark, TitleBar } from '@prism/design-system';
import { FolderOpen } from 'lucide-react';
import { replace, useFetcher } from 'react-router';

export async function clientLoader() {
  // Replaced, not pushed: going back must not return here and bounce forward again.
  if (await restoreLibrary()) {
    throw replace(await openingURL(requireLibrary()));
  }
  return null;
}

export default function Welcome() {
  const open = useFetcher({ key: 'open-library' });
  const opening = open.state !== 'idle';
  return (
    <main className="bg-window relative flex flex-1 flex-col items-center justify-center overflow-auto p-8">
      <TitleBar menuButton={<AppMenuButton />} />
      <PrismMark className="mb-6 w-40" />
      <span className="eyebrow">Your photos, where they are</span>
      <h1 className="mt-4 mb-2.5 text-3xl font-medium">A fresh perspective.</h1>
      <p className="text-label-secondary mb-7 text-center leading-loose">
        Open a folder and make yourself at home.
        <br />
        Your collection stays right where you left it.
      </p>
      <open.Form method="post" action="/library">
        <Button type="submit" variant="primary" disabled={opening}>
          <FolderOpen />
          {opening ? 'Opening…' : 'Choose a folder'}
        </Button>
      </open.Form>
      <span className="text-label-tertiary mt-4 text-xs">No imports. No library to maintain.</span>
      <StartScreenHosts />
    </main>
  );
}
