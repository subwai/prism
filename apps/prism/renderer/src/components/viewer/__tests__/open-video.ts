import { renderInLibrary } from '#components/__tests__/render';
import { ImageViewer } from '#components/viewer/image-viewer';
import { fakeAPI } from '#data/__tests__/fixtures';
import { setViewerPreferences } from '#data/preferences/viewer-preferences';
import type { PhotoEntry } from '@prism/shared';
import clip from '@prism/test-media/clip.webm?url';
import landscape from '@prism/test-media/landscape.jpg?url';
import { createElement, useState } from 'react';
import { expect } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';

type Screen = Awaited<ReturnType<typeof renderInLibrary>>['screen'];

const VIDEOS: PhotoEntry[] = [
  { id: 'clip.webm', kind: 'video', name: 'clip.webm', parentId: '.' },
  { id: 'film.webm', kind: 'video', name: 'film.webm', parentId: '.' },
  { id: 'landscape.jpg', kind: 'image', name: 'landscape.jpg', parentId: '.' },
];

function BrowsableVideoViewer({ initial }: { initial: number }) {
  const [index, setIndex] = useState(initial);
  const selected = VIDEOS[index] ?? null;
  return createElement(ImageViewer, {
    autoFocus: true,
    autoHide: true,
    browsing: {
      count: VIDEOS.length,
      index,
      step(offset, wrap = false) {
        const count = VIDEOS.length;
        const next = wrap ? (((index + offset) % count) + count) % count : index + offset;
        if (next >= 0 && next < count) {
          setIndex(next);
        }
      },
    },
    selected,
  });
}

/**
 * Renders `ImageViewer` directly inside `renderInLibrary` on `clip.webm` once it shows,
 * without booting the full app router, sidebar, or grid.
 */
export async function openVideo(initialName = 'clip.webm') {
  setViewerPreferences({ fit: true, muted: false, showInfo: false, volume: 1 });
  // Vitest Browser Mode defaults to a narrow 414px viewport, which clips the centered video
  // controls and causes Playwright hover() to scroll mid-transition.
  if (window.innerWidth < 800 || window.innerHeight < 600) {
    await page.viewport(800, 600);
  }
  // Reset the pointer away from the bottom toolbar so a previous test's hover doesn't
  // leave the volume drawer open or mid-transition when the next test mounts.
  await commands.mouse([{ move: { left: 0, top: 0 } }]);
  const api = fakeAPI(VIDEOS);
  api.getOriginalURL.mockImplementation((id) =>
    Promise.resolve(id.endsWith('.jpg') ? landscape : clip),
  );
  const initial = Math.max(
    0,
    VIDEOS.findIndex((entry) => entry.name === initialName),
  );
  const rendered = await renderInLibrary(createElement(BrowsableVideoViewer, { initial }), {
    api,
  });
  (rendered.screen.getByRole('region', { name: 'Image preview' }).element() as HTMLElement).focus();
  const video = initialName.endsWith('.webm') ? await shown(rendered.screen, initialName) : null;
  return { api, ...rendered, video: video as HTMLVideoElement };
}

/**
 * Waits for the video `name` to show in the viewer, and returns it: by name, since the next
 * video loads hidden alongside the last until it has a frame.
 */
export async function shown(screen: Screen, name: string) {
  const video = screen
    .getByRole('region', { name: 'Image preview' })
    .getByLabelText(name, { exact: true });
  await expect.element(video).toBeVisible();
  return video.element() as HTMLVideoElement;
}

/** Pauses with the keyboard, so the position holds still between seeks. */
export async function pause(video: HTMLVideoElement) {
  await expect.poll(() => video.currentTime, { interval: 10 }).toBeGreaterThan(0);
  await userEvent.keyboard('{Shift>}[Space]{/Shift}');
  await expect.poll(() => video.paused, { interval: 10 }).toBe(true);
}

/**
 * Puts a paused video back at its start, so a five-second seek stays inside the six-second
 * clip however long it played before pausing, which on a busy runner can be over a second.
 */
export async function rewind(video: HTMLVideoElement) {
  video.currentTime = 0;
  await expect.poll(() => video.currentTime, { interval: 10 }).toBe(0);
}
