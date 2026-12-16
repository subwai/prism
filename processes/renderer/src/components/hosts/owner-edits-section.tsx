import { formatHostActionError } from '#data/hosts/host-formatting';
import type { EditsForOwnerResult, PairedDevicesResult } from '#data/hosts/host-requests';
import { describeEditKind } from '#data/outbox/set-aside-edits';
import { Banner, Button, ListRow } from '@prism/design-system';
import { type EditForOwner, errorMessage, type OwnerDecision } from '@prism/shared';
import { TriangleAlert } from 'lucide-react';
import { use, useState } from 'react';

/** Why an edit waits for an owner, in a sentence. */
function whyItWaits(edit: EditForOwner) {
  return edit.waiting === 'too-many-items'
    ? `It moves or renames ${edit.itemCount.toLocaleString()} items, more than 500 at once.`
    : 'Its device’s clock was more than a day ahead when it was made.';
}

/**
 * What waits on a primary host for an owner, for an owner's Mac: edits from any device that move
 * or rename more than about 500 items, or were made with a clock far ahead, to apply or set
 * aside; devices whose edits failed to apply; and a pause in writing to turn off. Shows nothing
 * when nothing waits.
 */
export function OwnerEditsSection({
  hostId,
  waitingPromise,
  devicesPromise,
  onReload,
}: {
  hostId: string;
  waitingPromise: Promise<EditsForOwnerResult>;
  devicesPromise: Promise<PairedDevicesResult>;
  onReload: () => void;
}) {
  const result = use(waitingPromise);
  const devices = use(devicesPromise);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (result.kind === 'failed') {
    return <p className="text-label-secondary text-sm">{result.error}</p>;
  }
  const { edits, failedDevices, writing } = result.waiting;
  if (edits.length === 0 && failedDevices.length === 0 && writing.kind === 'writing') {
    return null;
  }
  const names = new Map(
    devices.kind === 'loaded'
      ? devices.devices.map((device) => [device.deviceId, device.name])
      : [],
  );
  const nameOf = (deviceId: string) => names.get(deviceId) ?? deviceId;

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onReload();
    } catch (error_) {
      setError(formatHostActionError(errorMessage(error_)));
    } finally {
      setBusy(false);
    }
  }
  const decide = (opId: string, decision: OwnerDecision) =>
    act(() => globalThis.app.hosts.decideEdit({ decision, hostId, opId }));

  return (
    <section aria-label="Waiting for an owner" className="flex flex-col gap-3">
      <h4 className="font-semibold">Waiting for an owner</h4>
      {writing.kind === 'paused' && (
        <Banner
          icon={<TriangleAlert className="text-warning" aria-hidden />}
          action={
            <Button
              disabled={busy}
              onClick={() => act(() => globalThis.app.hosts.resumeWriting(hostId))}
            >
              Turn Writing Back On
            </Button>
          }
        >
          This host stopped writing into the library after “{writing.path}” was rewritten whole, as
          older Prism builds do over the share. Update Prism on every Mac that edits through the
          share, then turn writing back on.
        </Banner>
      )}
      {edits.length > 0 && (
        <ul aria-label="Edits waiting for an owner">
          {edits.map((edit) => (
            <ListRow
              key={edit.opId}
              title={`${describeEditKind(edit.editKind)} from ${nameOf(edit.deviceId)}`}
            >
              <span className="flex items-baseline justify-between gap-4">
                <span>{whyItWaits(edit)}</span>
                <span className="flex shrink-0 gap-1.5">
                  {edit.decisions.includes('set-aside') && (
                    <Button disabled={busy} onClick={() => decide(edit.opId, 'set-aside')}>
                      Set Aside
                    </Button>
                  )}
                  {edit.decisions.includes('apply') && (
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() => decide(edit.opId, 'apply')}
                    >
                      Apply
                    </Button>
                  )}
                </span>
              </span>
            </ListRow>
          ))}
        </ul>
      )}
      {failedDevices.length > 0 && (
        <ul aria-label="Devices whose edits failed">
          {failedDevices.map((device) => (
            <ListRow key={device.deviceId} title={`Edits from ${nameOf(device.deviceId)} failed`}>
              {device.detail} The host tries again on its own.
            </ListRow>
          ))}
        </ul>
      )}
      {error && <p className="text-danger text-sm">{error}</p>}
    </section>
  );
}
