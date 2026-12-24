import { Slider } from '#components/fields/slider';
import { useState } from 'react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { commands, page } from 'vitest/browser';
// Declares the `commands.mouse` helper registered by `@prism/vitest-config`.
import '@prism/vitest-config/browser';

function skippableTimers() {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

function ControlledSlider({
  defaultValue = 170,
  min = 110,
  max = 240,
  step = 10,
}: {
  defaultValue?: number;
  min?: number;
  max?: number;
  step?: number;
}) {
  const [value, setValue] = useState(defaultValue);
  return (
    <Slider
      label="Thumbnail size"
      min={min}
      max={max}
      step={step}
      value={value}
      defaultValue={defaultValue}
      onChange={setValue}
    />
  );
}

describe('Slider', () => {
  test('goes back to its default value on a double-click', async () => {
    await render(<ControlledSlider />);
    const slider = page.getByRole('slider', { name: 'Thumbnail size' });
    await expect.element(slider).toHaveValue('170');
    await slider.fill('240');
    await expect.element(slider).toHaveValue('240');
    await slider.dblClick();
    await expect.element(slider).toHaveValue('170');
  });

  test('snaps to its default value while dragging, until held there', async () => {
    skippableTimers();
    await render(<ControlledSlider />);
    const slider = page.getByRole('slider', { name: 'Thumbnail size' });
    await expect.element(slider).toBeVisible();
    const box = slider.element().getBoundingClientRect();
    // Where the thumb's centre is at a value from 110 to 240; the thumb is ~15px wide.
    const at = (value: number) => ({
      left: box.left + 7.5 + ((value - 110) / 130) * (box.width - 15),
      top: box.top + box.height / 2,
    });
    await commands.mouse([{ move: at(230) }, { down: true }]);
    await expect.element(slider).toHaveValue('230');
    await commands.mouse([{ move: at(180), steps: 5 }]);
    await expect.element(slider).toHaveValue('170');
    // Holding at the snap point for 700 ms lets go of the default and takes the pointer's value.
    await vi.advanceTimersByTimeAsync(750);
    await expect.element(slider).toHaveValue('180');
    await commands.mouse([{ move: at(160), steps: 5 }]);
    await expect.element(slider).toHaveValue('160');
    await commands.mouse([{ up: true }]);
  });
});
