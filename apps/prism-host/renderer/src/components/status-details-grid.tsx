import { formatKeepAwakeLabel, formatStoredThumbnails } from '#format';
import { Badge, Button, cn } from '@prism/design-system';
import type { HostControlStatus } from '@prism/host-ipc';
import { formatBytes } from '@prism/shared';
import { Activity, FolderOpen, HardDrive, Moon, Users, Zap } from 'lucide-react';

function ActivityProgressRow({
  active,
  detail,
  label,
  progress,
}: {
  active: boolean;
  detail: string;
  label: string;
  progress?: number;
}) {
  return (
    <div className={cn('flex flex-col gap-1', !active && 'text-label-tertiary')}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className={active ? 'text-label' : 'text-label-tertiary'}>{label}</span>
        <span className="truncate tabular-nums">{detail}</span>
      </div>
      {progress !== undefined && (
        <progress
          className="progress-bar"
          value={Math.max(0, Math.min(1, progress))}
          max={1}
          aria-label={label}
        />
      )}
    </div>
  );
}

function formatWalkDetail(activity: HostControlStatus['activity']): string {
  if (activity.walk) {
    return `${activity.walk.looked.toLocaleString('en-US')} folders · ${activity.walk.found.toLocaleString('en-US')} items`;
  }
  if (activity.lastCheck) {
    return `Idle · ${activity.lastCheck.found.toLocaleString('en-US')} items`;
  }
  return 'Idle';
}

function formatRatio(done: number, total: number): number | undefined {
  return total > 0 ? done / total : undefined;
}

/** Library health, live indexing progress, connected clients, and disk space cards. */
export function StatusDetailsGrid({
  onOpenSettings,
  status,
}: {
  onOpenSettings: () => void;
  status: HostControlStatus;
}) {
  return (
    <div className="flex flex-col gap-3">
      <LibraryCard onOpenSettings={onOpenSettings} status={status} />
      <BackgroundWorkCard status={status} />
      <div className="grid grid-cols-2 gap-3">
        <ConnectedClientsCard status={status} />
        <DiskSpaceCard diskSpace={status.diskSpace} />
      </div>
    </div>
  );
}

/** The folder the host serves and whether it can be reached. */
function LibraryCard({
  onOpenSettings,
  status,
}: {
  onOpenSettings: () => void;
  status: HostControlStatus;
}) {
  return (
    <section className="border-separator bg-fill rounded-card flex flex-col gap-2 border p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FolderOpen size={15} className="text-label-secondary" />
          <h2 className="eyebrow">Library</h2>
        </div>
        {status.libraryRootPath ? (
          <Badge
            className={
              status.libraryOnline
                ? 'border-accent/50 text-accent'
                : 'border-warning-border bg-warning-fill text-warning'
            }
          >
            {status.libraryOnline ? 'Online' : 'Offline'}
          </Badge>
        ) : (
          <Badge>Not configured</Badge>
        )}
      </div>
      {status.libraryRootPath ? (
        <p className="text-label truncate text-sm select-text">{status.libraryRootPath}</p>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <p className="text-label-secondary text-sm">
            Choose a photo library folder to start indexing.
          </p>
          <Button onClick={onOpenSettings}>Choose Folder…</Button>
        </div>
      )}
    </section>
  );
}

/** What the host is reading or making in the background, and whether that keeps the computer awake. */
function BackgroundWorkCard({ status }: { status: HostControlStatus }) {
  const { activity } = status;
  const detailsActive =
    activity.details !== null && activity.details.read < activity.details.photos;
  return (
    <section className="border-separator bg-fill rounded-card flex flex-col gap-2.5 border p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity size={15} className="text-label-secondary" />
          <h2 className="eyebrow">Indexing &amp; Background Work</h2>
        </div>
        <Badge
          className={
            status.isKeepingAwake
              ? 'border-accent/50 text-accent'
              : 'border-separator text-label-tertiary'
          }
        >
          {status.isKeepingAwake ? (
            <span className="inline-flex items-center gap-1">
              <Zap size={10} />
              Keeping Awake
            </span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <Moon size={10} />
              Keep Awake: {formatKeepAwakeLabel(status.settings.keepAwake)}
            </span>
          )}
        </Badge>
      </div>

      <ActivityProgressRow
        active={activity.walk !== null}
        label="Folder scan"
        detail={formatWalkDetail(activity)}
      />
      <ActivityProgressRow
        active={detailsActive}
        label="Photo details"
        detail={
          activity.details
            ? `${activity.details.read.toLocaleString('en-US')} / ${activity.details.photos.toLocaleString('en-US')}`
            : 'Up to date'
        }
        progress={
          detailsActive && activity.details
            ? formatRatio(activity.details.read, activity.details.photos)
            : undefined
        }
      />
      <ActivityProgressRow
        active={activity.packedThumbnails !== null}
        label="Thumbnails"
        detail={
          activity.packedThumbnails
            ? `${activity.packedThumbnails.built.toLocaleString('en-US')} / ${activity.packedThumbnails.total.toLocaleString('en-US')}`
            : formatStoredThumbnails(status.storedThumbnails)
        }
        progress={
          activity.packedThumbnails
            ? formatRatio(activity.packedThumbnails.built, activity.packedThumbnails.total)
            : undefined
        }
      />
      <ActivityProgressRow
        active={activity.snapshotBuilding}
        label="Catalog snapshot"
        detail={activity.snapshotBuilding ? 'Building snapshot…' : 'Idle'}
      />
    </section>
  );
}

/** How many apps are connected, and where they reach the host. */
function ConnectedClientsCard({ status }: { status: HostControlStatus }) {
  return (
    <section className="border-separator bg-fill rounded-card flex flex-col gap-1 border p-3.5">
      <div className="flex items-center gap-2">
        <Users size={14} className="text-label-secondary" />
        <h2 className="eyebrow">Connected Clients</h2>
      </div>
      <p className="text-xl font-semibold tabular-nums">
        {status.activity.connectedClients.toLocaleString('en-US')}
      </p>
      <p className="text-label-tertiary text-xs">
        Port {status.address.port} · v{status.prismVersion}
      </p>
    </section>
  );
}

/** How full the library's disk is. */
function DiskSpaceCard({ diskSpace }: { diskSpace: HostControlStatus['diskSpace'] }) {
  const diskUsedRatio =
    diskSpace && diskSpace.totalBytes > 0
      ? (diskSpace.totalBytes - diskSpace.freeBytes) / diskSpace.totalBytes
      : null;
  return (
    <section className="border-separator bg-fill rounded-card flex flex-col gap-1.5 border p-3.5">
      <div className="flex items-center gap-2">
        <HardDrive size={14} className="text-label-secondary" />
        <h2 className="eyebrow">Disk Space</h2>
      </div>
      {diskSpace ? (
        <>
          <p className="text-base font-medium tabular-nums">
            {formatBytes(diskSpace.freeBytes)} free
          </p>
          {diskUsedRatio !== null && (
            <progress
              className="progress-bar"
              value={Math.max(0, Math.min(1, diskUsedRatio))}
              max={1}
              aria-label="Disk usage"
            />
          )}
          <p className="text-label-tertiary text-xs tabular-nums">
            of {formatBytes(diskSpace.totalBytes)} total
          </p>
        </>
      ) : (
        <p className="text-label-tertiary text-sm">Unavailable</p>
      )}
    </section>
  );
}
