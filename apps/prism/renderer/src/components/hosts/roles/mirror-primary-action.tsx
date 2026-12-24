import { MovePrimaryButton } from '#components/hosts/roles/move-primary-button';
import { PromoteMirrorButton } from '#components/hosts/roles/promote-mirror-button';
import { Button, Spinner } from '@prism/design-system';
import type { MirrorStatus, SavedHost } from '@prism/shared';
import type { ReactNode } from 'react';

/**
 * What an owner can have a mirror do about its library's primary, if anything: follow it, when the
 * mirror still copies the host that was the primary before; find it at its new address, or replace
 * it, when it can't be reached; or take over from it, once the mirror has every file.
 */
export function MirrorPrimaryAction({
  busy,
  mirror,
  primary,
  status,
  onAct,
  onReload,
}: {
  busy: boolean;
  mirror: SavedHost;
  primary: SavedHost;
  status: MirrorStatus;
  /** Runs a change to the mirror, and shows why if it fails. */
  onAct: (action: () => Promise<void>) => void;
  onReload: () => void;
}) {
  const { hasCompared, missingFiles, primaryKey, problem } = status;
  const pair = { hostId: mirror.hostId, primaryHostId: primary.hostId };
  const isPrimarysOwner = primary.role === 'owner';
  if (primary.fingerprint !== primaryKey) {
    return isPrimarysOwner ? (
      <ActionRow
        explanation={`${primary.displayName} is this library’s primary now. This mirror still copies another host.`}
      >
        <Button
          disabled={busy}
          onClick={() => onAct(() => globalThis.app.hosts.followPrimary(pair))}
        >
          {busy && <Spinner />}
          Follow {primary.displayName}
        </Button>
      </ActionRow>
    ) : null;
  }
  if (problem?.isPrimaryUnreachable) {
    return (
      <>
        <ActionRow
          explanation={`If the address of ${primary.displayName} has changed, this Mac can tell the mirror the new one.`}
        >
          <Button
            disabled={busy}
            onClick={() => onAct(() => globalThis.app.hosts.updatePrimaryAddress(pair))}
          >
            {busy && <Spinner />}
            Update Address
          </Button>
        </ActionRow>
        {isPrimarysOwner && (
          <ActionRow
            explanation={`If ${primary.displayName} is broken or lost, ${mirror.displayName} can become the primary in its place.`}
          >
            <PromoteMirrorButton
              mirror={mirror}
              primary={primary}
              status={status}
              onDone={onReload}
            />
          </ActionRow>
        )}
      </>
    );
  }
  const hasEveryFile = hasCompared && missingFiles === 0 && !problem;
  return hasEveryFile && isPrimarysOwner ? (
    <ActionRow
      explanation={`${mirror.displayName} can take over from ${primary.displayName} as the host that takes edits.`}
    >
      <MovePrimaryButton mirror={mirror} primary={primary} onDone={onReload} />
    </ActionRow>
  ) : null;
}

function ActionRow({ children, explanation }: { children: ReactNode; explanation: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-label-secondary text-sm">{explanation}</span>
      {children}
    </div>
  );
}
