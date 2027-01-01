import { gpuStatus, type RenderAcceleration, renderPhoto } from '@prism/photo-engine';
import sharp from 'sharp';
import { expect, test } from 'vitest';

// These start the computer's own graphics card, if it has one. CI's computers don't.

const BACKENDS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'metal',
  linux: 'vulkan',
  win32: 'dx12',
};

function renderGrey(acceleration: RenderAcceleration) {
  return sharp({ create: { background: '#808080', channels: 3, height: 8, width: 12 } })
    .png()
    .toBuffer()
    .then((photo) =>
      renderPhoto(photo, { acceleration, tone: { exposure: 1 }, type: 'image/jpeg' }),
    );
}

test('names the graphics card, or says why there is none', async () => {
  const status = await gpuStatus();
  expect(status).toEqual(
    status.available
      ? {
          adapterName: expect.stringMatching(/./u),
          available: true,
          backend: BACKENDS[process.platform],
          maxBufferSize: expect.any(Number),
          maxStorageBufferBindingSize: expect.any(Number),
        }
      : { available: false, reason: expect.stringMatching(/./u) },
  );
});

test('renders without a graphics card unless told to use one', async () => {
  const { available } = await gpuStatus();
  const size = { height: 8, width: 12 };
  await expect(renderGrey('auto')).resolves.toMatchObject(size);
  await expect(renderGrey('cpu')).resolves.toMatchObject(size);
  const onGraphicsCard = renderGrey('gpu');
  await (available
    ? expect(onGraphicsCard).resolves.toMatchObject(size)
    : expect(onGraphicsCard).rejects.toThrow("Can't render on the graphics card"));
});
