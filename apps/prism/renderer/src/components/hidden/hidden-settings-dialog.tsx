import {
  Button,
  ChoiceToggle,
  Dialog,
  DialogFooter,
  DialogTitle,
  TextField,
} from '@prism/design-system';
import {
  type HiddenLockStatus,
  type HiddenUnlockMethod,
  MIN_HIDDEN_CODE_LENGTH,
} from '@prism/shared';
import { type FormEvent, useId, useState } from 'react';

interface HiddenSettingsDialogProps {
  status: HiddenLockStatus;
  /** Folder waiting to be hidden once a preset code is configured. */
  pendingFolderName?: string;
  onSaved: () => void;
  onClose: () => void;
}

/**
 * Configures the active unlock method for hidden folders: native OS authentication (Touch ID /
 * laptop password) or a preset code. Requires verifying the current method before changing an
 * already configured lock.
 */
export function HiddenSettingsDialog({
  status,
  pendingFolderName,
  onSaved,
  onClose,
}: HiddenSettingsDialogProps) {
  const titleId = useId();
  const [method, setMethod] = useState<HiddenUnlockMethod>(
    pendingFolderName ? 'code' : status.method,
  );
  const [currentCode, setCurrentCode] = useState('');
  const [newCode, setNewCode] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const needsCurrentCode = status.method === 'code' && status.hasCode;
  const needsNewCode = method === 'code' && !status.hasCode;
  const changingCode = method === 'code' && (needsNewCode || newCode.length > 0);
  const needsSystemVerify =
    status.method === 'system' && (status.hasCode || status.hasHiddenFolders);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) {
      return;
    }
    if (changingCode) {
      if (newCode.length < MIN_HIDDEN_CODE_LENGTH) {
        setError(`Enter a code of at least ${MIN_HIDDEN_CODE_LENGTH} characters.`);
        return;
      }
      if (newCode !== confirmCode) {
        setError('The two codes do not match.');
        return;
      }
    }
    if (needsCurrentCode && currentCode.length === 0) {
      setError('Enter your current preset code to save changes.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await globalThis.app.hidden.updateSettings({
        ...(needsCurrentCode ? { currentCode } : {}),
        method,
        ...(changingCode ? { newCode } : {}),
      });
      switch (result.kind) {
        case 'saved': {
          onSaved();
          break;
        }
        case 'cancelled': {
          break;
        }
        case 'failed': {
          setError(result.error);
          break;
        }
        // No default
      }
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  }

  const submitLabel = pendingFolderName ? 'Save & Hide' : 'Save';
  return (
    <Dialog labelledBy={titleId} size="small" onClose={onClose}>
      <form className="contents" onSubmit={handleSubmit}>
        <DialogTitle id={titleId}>
          {pendingFolderName
            ? `Set Code to Hide “${pendingFolderName}”`
            : 'Hidden Folders Settings'}
        </DialogTitle>
        <p className="text-label-secondary text-sm">
          Hidden folders stay in place on disk and are hidden only in Prism on this computer. They
          lock automatically when Prism quits or your computer sleeps or locks.
        </p>

        <div className="flex flex-col gap-1.5">
          <span className="text-label-secondary text-sm">Unlock method</span>
          {status.systemAuthAvailable ? (
            <ChoiceToggle
              label="Unlock method"
              value={method}
              onChange={(next) => {
                setMethod(next);
                setError(null);
              }}
              choices={[
                { label: status.systemAuthLabel, value: 'system' },
                { label: 'Preset code', value: 'code' },
              ]}
            />
          ) : (
            <p className="text-label text-sm">
              Preset code (system authentication is not available on this computer)
            </p>
          )}
        </div>

        {needsCurrentCode && (
          <TextField
            label="Current code"
            type="password"
            value={currentCode}
            onChange={setCurrentCode}
            autoFocus={!needsNewCode}
            required
            disabled={saving}
            placeholder="Enter current code"
          />
        )}

        {method === 'code' && (
          <>
            <TextField
              label={status.hasCode ? 'New preset code (optional)' : 'Preset code'}
              type="password"
              value={newCode}
              onChange={setNewCode}
              autoFocus={needsNewCode}
              required={needsNewCode}
              disabled={saving}
              hint={`At least ${MIN_HIDDEN_CODE_LENGTH} characters.`}
              placeholder={status.hasCode ? 'Leave blank to keep current code' : 'Choose a code'}
            />
            {changingCode && (
              <TextField
                label="Confirm preset code"
                type="password"
                value={confirmCode}
                onChange={setConfirmCode}
                required
                disabled={saving}
                placeholder="Re-enter code"
              />
            )}
          </>
        )}

        {needsSystemVerify && (
          <p className="text-label-tertiary text-xs">
            You’ll be asked to confirm with {status.systemAuthLabel} before saving.
          </p>
        )}

        {error && (
          <p role="alert" className="text-danger text-sm">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button type="button" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Saving…' : submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
