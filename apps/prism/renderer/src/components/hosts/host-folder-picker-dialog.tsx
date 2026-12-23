import { type BrowseFoldersResult, loadHostFolders } from '#data/hosts/host-requests';
import {
  Badge,
  Button,
  Dialog,
  DialogFooter,
  DialogTitle,
  EmptyState,
  LoadingState,
  Spinner,
} from '@prism/design-system';
import { errorMessage, type HostDiskFolderEntry } from '@prism/shared';
import { ArrowUp, ChevronRight, Folder, HardDrive, Lock, RefreshCw } from 'lucide-react';
import { Suspense, use, useId, useState } from 'react';

/** Splits a Windows or POSIX absolute path into clickable segments for a path trail. */
function pathSegments(fullPath: string): { label: string; path: string }[] {
  const isWindows = /^[a-zA-Z]:[\\/]/u.test(fullPath) || fullPath.startsWith(String.raw`\\`);
  const separator = isWindows ? '\\' : '/';
  if (fullPath === '/') {
    return [{ label: '/', path: '/' }];
  }
  const normalized = fullPath.replace(/[\\/]+$/u, '');
  if (isWindows && /^[a-zA-Z]:$/u.test(normalized)) {
    return [{ label: `${normalized}\\`, path: `${normalized}\\` }];
  }
  const parts = normalized.split(/[\\/]+/u).filter(Boolean);
  const segments: { label: string; path: string }[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? '';
    if (index === 0 && isWindows) {
      segments.push({ label: `${part}\\`, path: `${part}\\` });
    } else if (index === 0 && !isWindows) {
      segments.push({ label: part, path: `/${part}` });
    } else {
      const parent = segments[index - 1]?.path ?? '';
      const prefix = parent.endsWith(separator) ? parent : `${parent}${separator}`;
      segments.push({ label: part, path: `${prefix}${part}` });
    }
  }
  return segments;
}

function FolderListContent({
  browsePromise,
  selectedPath,
  onSelect,
  onOpenFolder,
  onRetry,
}: {
  browsePromise: Promise<BrowseFoldersResult>;
  selectedPath: string | null;
  onSelect: (entry: HostDiskFolderEntry) => void;
  onOpenFolder: (path: string | null) => void;
  onRetry: () => void;
}) {
  const result = use(browsePromise);
  if (result.kind === 'failed') {
    return (
      <EmptyState
        title="Could not read folders on this host"
        description={result.error}
        action={
          <Button onClick={onRetry}>
            <RefreshCw />
            Try again
          </Button>
        }
      />
    );
  }
  const { currentPath, entries, parentPath } = result.data;
  const segments = currentPath ? pathSegments(currentPath) : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-separator flex items-center gap-2 border-b px-5 py-2">
        <Button
          disabled={currentPath === null}
          onClick={() => onOpenFolder(parentPath)}
          title="Go up one folder"
        >
          <ArrowUp />
          Up
        </Button>
        <nav
          aria-label="Host folder path"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm"
        >
          <button
            type="button"
            onClick={() => onOpenFolder(null)}
            className="text-label-secondary hover:text-label hover:bg-fill rounded-control inline-flex shrink-0 items-center gap-1 px-1.5 py-0.5"
          >
            <HardDrive size={13} aria-hidden />
            Drives
          </button>
          {segments.map((segment) => (
            <span key={segment.path} className="inline-flex shrink-0 items-center gap-1">
              <ChevronRight size={12} className="text-label-tertiary" aria-hidden />
              <button
                type="button"
                onClick={() => onOpenFolder(segment.path)}
                className="text-label-secondary hover:text-label hover:bg-fill rounded-control max-w-44 truncate px-1.5 py-0.5"
                title={segment.path}
              >
                {segment.label}
              </button>
            </span>
          ))}
        </nav>
      </div>

      {entries.length === 0 ? (
        <EmptyState
          title={currentPath ? 'No subfolders here' : 'No drives available'}
          description={
            currentPath
              ? 'You can still choose this folder.'
              : 'Prism Host did not list any readable drives or root volumes.'
          }
        />
      ) : (
        <ul
          aria-label="Folders on host"
          className="divide-separator min-h-0 flex-1 divide-y overflow-auto"
        >
          {entries.map((entry) => {
            const isSelected = selectedPath === entry.path;
            return (
              <li key={entry.path} className="flex items-center">
                <button
                  type="button"
                  disabled={!entry.readable}
                  aria-pressed={isSelected}
                  onClick={() => onSelect(entry)}
                  onDoubleClick={() => {
                    if (entry.readable) {
                      onOpenFolder(entry.path);
                    }
                  }}
                  className="hover:bg-fill aria-pressed:bg-fill-focused flex min-w-0 flex-1 items-center gap-2.5 px-5 py-2.5 text-left transition-colors disabled:opacity-45"
                >
                  {currentPath === null ? (
                    <HardDrive size={15} className="text-label-secondary shrink-0" aria-hidden />
                  ) : (
                    <Folder size={15} className="text-label-secondary shrink-0" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium">{entry.name}</span>
                  {!entry.readable && (
                    <Badge className="inline-flex items-center gap-1">
                      <Lock size={9} aria-hidden />
                      No access
                    </Badge>
                  )}
                </button>
                {entry.readable && entry.hasSubfolders && (
                  <div className="pr-3">
                    <Button onClick={() => onOpenFolder(entry.path)} title={`Open ${entry.name}`}>
                      Open
                      <ChevronRight />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Lets an owner browse the drives and folders on a Prism Host's own disks and pick one, which
 * `onConfirm` then puts to use. If that fails, the dialog stays open and says why.
 */
export function HostFolderPickerDialog({
  hostId,
  title,
  description,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  hostId: string;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: (path: string) => Promise<void>;
  onClose: () => void;
}) {
  const titleId = useId();
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [browsePromise, setBrowsePromise] = useState(() => loadHostFolders(hostId, null));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const chosenPath = selectedPath ?? currentPath;

  function openFolder(nextPath: string | null) {
    setCurrentPath(nextPath);
    setSelectedPath(null);
    setSaveError(null);
    setBrowsePromise(loadHostFolders(hostId, nextPath));
  }

  async function confirmSelection() {
    if (!chosenPath) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await onConfirm(chosenPath);
    } catch (error) {
      setSaveError(errorMessage(error) || 'The host could not use that folder.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog labelledBy={titleId} onClose={onClose} size="medium">
      <div className="border-separator flex flex-col gap-1 border-b px-5 py-4">
        <DialogTitle id={titleId}>{title}</DialogTitle>
        <p className="text-label-secondary text-sm">{description}</p>
      </div>

      <Suspense fallback={<LoadingState label="Reading folders on host…" />}>
        <FolderListContent
          browsePromise={browsePromise}
          selectedPath={selectedPath}
          onSelect={(entry) => {
            setSelectedPath(entry.path);
            setSaveError(null);
          }}
          onOpenFolder={openFolder}
          onRetry={() => openFolder(currentPath)}
        />
      </Suspense>

      <div className="border-separator flex flex-col gap-2.5 border-t px-5 py-3">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-label-secondary shrink-0">Selected folder:</span>
          <span className="truncate font-medium" title={chosenPath ?? undefined}>
            {chosenPath ?? 'Choose a drive or folder above'}
          </span>
        </div>
        {saveError && (
          <div
            role="alert"
            className="bg-danger-fill border-danger-border text-danger rounded-field border px-3 py-2 text-sm"
          >
            {saveError}
          </div>
        )}
        <DialogFooter>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!chosenPath || saving} onClick={confirmSelection}>
            {saving && <Spinner />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}
