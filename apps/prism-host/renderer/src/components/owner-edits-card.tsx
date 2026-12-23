import { ErrorText } from '#components/error-text';
import { notesForOwnerQuery, queryErrorMessage } from '#owner-queries';
import { useHostChange } from '#use-host-change';
import { Button, ListRow } from '@prism/design-system';
import type { HostAppAPI, HostControlStatus } from '@prism/host-ipc';
import { describeEditKind, describeWaitForOwner, type OwnerDecision } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import { UserCheck } from 'lucide-react';

/**
 * What waits on this primary for an owner: edits that move or rename very many items, or were made
 * with a clock far ahead, to apply or set aside; and devices whose edits failed to apply. Shows
 * nothing when nothing waits.
 */
export function OwnerEditsCard({
  api,
  devices,
}: {
  api: HostAppAPI;
  devices: HostControlStatus['devices'];
}) {
  const { data: waiting, error: loadError, refetch } = useQuery(notesForOwnerQuery(api));
  const { busy, error: changeError, run } = useHostChange();
  const error = changeError ?? queryErrorMessage(loadError);
  const { failedDevices = [], questions = [] } = waiting ?? {};
  if (questions.length === 0 && failedDevices.length === 0 && !error) {
    return null;
  }
  const nameOf = (deviceId: string) =>
    devices.find((device) => device.deviceId === deviceId)?.name ?? deviceId;
  const decide = (opId: string, decision: OwnerDecision) => {
    run(async () => {
      await api.decideNote({ decision, opId });
      await refetch();
    }).catch(() => null);
  };

  return (
    <section
      aria-label="Waiting for an owner"
      className="border-separator bg-fill rounded-card flex flex-col gap-2 border p-3.5"
    >
      <div className="flex items-center gap-2">
        <UserCheck size={15} className="text-label-secondary" />
        <h2 className="eyebrow">Waiting for an Owner</h2>
      </div>
      {questions.length > 0 && (
        <ul aria-label="Edits waiting for an owner">
          {questions.map((question) => (
            <ListRow
              key={question.opId}
              title={`${describeEditKind(question.noteKind)} from ${nameOf(question.deviceId)}`}
            >
              <span className="flex items-baseline justify-between gap-4">
                <span>{describeWaitForOwner(question)}</span>
                <span className="flex shrink-0 gap-1.5">
                  {question.decisions.includes('set-aside') && (
                    <Button disabled={busy} onClick={() => decide(question.opId, 'set-aside')}>
                      Set Aside
                    </Button>
                  )}
                  {question.decisions.includes('apply') && (
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() => decide(question.opId, 'apply')}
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
          {failedDevices.map(({ detail, deviceId }) => (
            <ListRow key={deviceId} title={`Edits from ${nameOf(deviceId)} failed`}>
              {detail} The host tries again on its own.
            </ListRow>
          ))}
        </ul>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </section>
  );
}
