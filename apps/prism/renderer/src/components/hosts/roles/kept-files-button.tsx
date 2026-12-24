import { ConfirmedHostAction } from '#components/hosts/confirmed-host-action';
import { Select } from '@prism/design-system';
import { describeKeptDays, KEPT_DAYS_CHOICES, type SavedHost } from '@prism/shared';
import { History } from 'lucide-react';
import { useState } from 'react';

const OPTIONS = KEPT_DAYS_CHOICES.map((days) => ({
  label: describeKeptDays(days),
  value: String(days),
}));

/**
 * An owner's button to choose how long `mirror` keeps the files it replaces or deletes. A shorter
 * time deletes files it has already kept for longer, so the dialog says so first.
 */
export function KeptFilesButton({
  keptDays,
  mirror,
  onDone,
}: {
  /** How many days it keeps them now. */
  keptDays: number;
  mirror: SavedHost;
  onDone: () => void;
}) {
  const [chosen, setChosen] = useState(String(keptDays));

  async function save() {
    const days = KEPT_DAYS_CHOICES.find((choice) => String(choice) === chosen);
    if (days !== undefined) {
      await globalThis.app.hosts.setKeptDays({ hostId: mirror.hostId, keptDays: days });
    }
  }

  return (
    <ConfirmedHostAction
      action={save}
      icon={History}
      label="Change"
      title={`How long should “${mirror.displayName}” keep replaced and deleted files?`}
      onDone={onDone}
      onOpen={() => setChosen(String(keptDays))}
    >
      <Select label="Keep files for" value={chosen} options={OPTIONS} onChange={setChosen} />
      {Number(chosen) < keptDays && (
        <p>
          Files it has already kept for more than {describeKeptDays(Number(chosen))} are deleted for
          good.
        </p>
      )}
    </ConfirmedHostAction>
  );
}
