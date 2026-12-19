import { Dialog } from '#components/window/dialog';
import { useState } from 'react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';

test('stays open across re-renders and ref changes without closing and reopening', async () => {
  const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
  const close = vi.spyOn(HTMLDialogElement.prototype, 'close');
  onTestFinished(() => {
    vi.restoreAllMocks();
  });

  const attached: number[] = [];
  const detached: number[] = [];
  function Harness() {
    const [count, setCount] = useState(0);
    return (
      <Dialog
        ref={(element) => {
          if (!element) {
            return;
          }
          attached.push(count);
          return () => {
            detached.push(count);
          };
        }}
        label="Sample"
        onClose={() => null}
      >
        <button type="button" onClick={() => setCount((current) => current + 1)}>
          Update {count}
        </button>
      </Dialog>
    );
  }

  const screen = await render(<Harness />);
  await expect.element(page.getByRole('dialog', { name: 'Sample' })).toBeVisible();
  expect(showModal).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  expect(attached).toEqual([0]);

  await page.getByRole('button', { name: 'Update 0' }).click();
  await expect.element(page.getByRole('button', { name: 'Update 1' })).toBeVisible();
  expect(showModal).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  expect(detached).toEqual([0]);
  expect(attached).toEqual([0, 1]);

  await screen.unmount();
  expect(close).toHaveBeenCalledTimes(1);
  expect(detached).toEqual([0, 1]);
});
