import {
  Buttons,
  Feedback,
  Fields,
  Inspectors,
  Media,
  Overlays,
  Sidebars,
  Tokens,
  Toolbars,
} from '#catalog/index';
import { Window } from '#index';
import { describe, expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import '#__tests__/style.css';

const SECTIONS = [
  'Colours',
  'Type',
  'Radii and shadows',
  'Buttons',
  'Fields',
  'Toolbar',
  'Sidebar',
  'Feedback',
  'Media',
  'Overlays',
  'Inspector',
];

function Catalog() {
  return (
    <Window className="bg-window select-text">
      <main className="min-h-0 flex-1 overflow-auto">
        <Tokens />
        <Buttons />
        <Fields />
        <Toolbars />
        <Sidebars />
        <Feedback />
        <Media />
        <Overlays />
        <Inspectors />
      </main>
    </Window>
  );
}

describe('design system catalog', () => {
  test('renders every catalog section', async () => {
    const screen = await render(<Catalog />);
    for (const title of SECTIONS) {
      const section = screen.container.querySelector<HTMLElement>(`[data-catalog="${title}"]`);
      expect(section, `section "${title}"`).not.toBeNull();
      expect(section?.getBoundingClientRect().height ?? 0).toBeGreaterThan(0);
    }
  });

  test('opens and closes the sample small dialog', async () => {
    const screen = await render(<Overlays />);
    await screen.getByRole('button', { name: 'Open dialog' }).click();
    const dialog = screen.getByRole('dialog', { name: 'Rename “landscape.jpg”' });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByRole('textbox', { name: 'Name' }))
      .toHaveValue('landscape.jpg');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  });

  test('opens the sample folder picker and selects a folder', async () => {
    const screen = await render(<Overlays />);
    await screen.getByRole('button', { name: 'Open folder picker' }).click();
    const dialog = screen.getByRole('dialog', { name: 'Choose Library Folder' });
    await expect.element(dialog).toBeVisible();
    const folder = dialog.getByRole('option', { name: '2024' });
    await folder.click();
    await expect.element(folder).toHaveAttribute('aria-selected', 'true');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  });
});
