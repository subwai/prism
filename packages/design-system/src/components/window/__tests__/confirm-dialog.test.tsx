import { ConfirmDialog } from '#components/window/confirm-dialog';
import { describe, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';

describe('ConfirmDialog', () => {
  test('gates confirmation on typeToConfirm and displays errors as an alert', async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    await render(
      <ConfirmDialog
        title="Replace Primary?"
        confirmLabel="Replace Primary"
        typeToConfirm="Windows PC"
        error="Could not reach the host."
        variant="danger"
        onCancel={onCancel}
        onConfirm={onConfirm}
      >
        <p>Files that were never copied will be lost.</p>
      </ConfirmDialog>,
    );

    const dialog = page.getByRole('dialog', { name: 'Replace Primary?' });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByRole('alert')).toHaveTextContent('Could not reach the host.');

    const confirm = dialog.getByRole('button', { name: 'Replace Primary' });
    await expect.element(confirm).toBeDisabled();

    await dialog.getByRole('textbox', { name: 'Type “Windows PC” to confirm' }).fill('Windows PC');
    await expect.element(confirm).toBeEnabled();
    await confirm.click();
    expect(onConfirm).toHaveBeenCalledOnce();

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  test('disables both buttons and shows busyLabel while busy', async () => {
    await render(
      <ConfirmDialog
        busy
        busyLabel="Clearing…"
        title="Clear Thumbnails?"
        confirmLabel="Clear Thumbnails"
        onCancel={() => null}
        onConfirm={() => null}
      >
        <p>Deletes stored thumbnails.</p>
      </ConfirmDialog>,
    );

    const dialog = page.getByRole('dialog', { name: 'Clear Thumbnails?' });
    await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await expect.element(dialog.getByRole('button', { name: 'Clearing…' })).toBeDisabled();
  });
});
