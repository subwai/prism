import { openVideo, pause, shown } from '#components/viewer/__tests__/open-video';
import { describe, expect, onTestFinished, test } from 'vitest';
import { userEvent } from 'vitest/browser';

describe('video viewer', () => {
  test('Right moves on from a watched video, and Left comes back', async () => {
    const { screen, video } = await openVideo();
    await pause(video);
    await userEvent.keyboard('{ArrowRight}');
    await shown(screen, 'film.webm');
    await userEvent.keyboard('{ArrowLeft}');
    await shown(screen, 'clip.webm');
  });

  test('no video plays on unseen after browsing quickly past it', async () => {
    // Every video the page makes, whether or not it ever reaches the document.
    const videos: HTMLVideoElement[] = [];
    const { createElement } = Document.prototype;
    Document.prototype.createElement = function recordVideos(
      this: Document,
      tagName: string,
      options?: ElementCreationOptions,
    ) {
      const element: unknown = Reflect.apply(createElement, this, [tagName, options]);
      if (element instanceof HTMLVideoElement) {
        videos.push(element);
      }
      return element;
    } as typeof createElement;
    onTestFinished(() => {
      Document.prototype.createElement = createElement;
    });

    const { screen } = await openVideo('landscape.jpg');
    const preview = screen.getByRole('region', { name: 'Image preview' });
    const photo = preview.getByRole('img', { name: 'landscape.jpg' });
    await expect.element(photo).toBeVisible();

    // Step quickly back and forth across both videos and land back on the photo.
    for (let round = 0; round < 3; round += 1) {
      for (const key of ['{ArrowLeft}', '{ArrowLeft}', '{ArrowRight}', '{ArrowRight}']) {
        await userEvent.keyboard(key);
      }
    }
    await expect.element(photo).toBeVisible();
    await screen.unmount();
    // Wait for any in-flight media loads to settle so a leaked video would have started playing.
    await new Promise((resolve) => {
      setTimeout(resolve, 150);
    });
    expect(videos.filter((video) => !video.paused)).toHaveLength(0);
  });
});
