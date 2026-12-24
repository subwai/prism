import { Button, Dialog, DialogFooter, DialogTitle, TextField } from '@prism/design-system';
import { type FormEvent, useId, useState } from 'react';

/** Prompts for the preset unlock code when code unlock is the active method. */
export function UnlockHiddenDialog({
  onUnlocked,
  onClose,
}: {
  onUnlocked: () => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!code || submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await globalThis.app.hidden.unlock(code);
      switch (result.kind) {
        case 'unlocked': {
          onUnlocked();
          break;
        }
        case 'cancelled': {
          onClose();
          break;
        }
        case 'failed': {
          setError(result.error);
          setCode('');
          break;
        }
        // No default
      }
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : 'Could not unlock hidden folders.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog labelledBy={titleId} size="small" onClose={onClose}>
      <form className="contents" onSubmit={handleSubmit}>
        <DialogTitle id={titleId}>Unlock Hidden Folders</DialogTitle>
        <TextField
          label="Preset code"
          type="password"
          value={code}
          onChange={setCode}
          autoFocus
          required
          disabled={submitting}
          error={error}
          placeholder="Enter your code"
        />
        <DialogFooter>
          <Button type="button" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={submitting || code.length === 0}>
            {submitting ? 'Unlocking…' : 'Unlock'}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
