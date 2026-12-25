import { useCopiedFeedback } from '#use-copied-feedback';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';

afterEach(() => {
  vi.useRealTimers();
});

function CopyHarness({ durationMs = 2000 }: { durationMs?: number }) {
  const { copied, markCopied } = useCopiedFeedback(durationMs);
  return (
    <button type="button" onClick={markCopied}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

describe('useCopiedFeedback', () => {
  test('resets the timer on repeated clicks and reverts after the duration', async () => {
    vi.useFakeTimers();
    await render(<CopyHarness durationMs={1500} />);

    const button = page.getByRole('button', { name: 'Copy' });
    await button.click();
    await expect.element(page.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1000);
    await expect.element(page.getByRole('button', { name: 'Copied' })).toBeVisible();

    // Clicking again restarts the full 1500 ms countdown instead of letting the first timer fire.
    await page.getByRole('button', { name: 'Copied' }).click();
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1000);
    await expect.element(page.getByRole('button', { name: 'Copied' })).toBeVisible();

    await vi.advanceTimersByTimeAsync(500);
    await expect.element(page.getByRole('button', { name: 'Copy' })).toBeVisible();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('clears the pending timer on unmount', async () => {
    vi.useFakeTimers();
    const screen = await render(<CopyHarness durationMs={2000} />);

    await page.getByRole('button', { name: 'Copy' }).click();
    await expect.element(page.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(vi.getTimerCount()).toBe(1);

    await screen.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
