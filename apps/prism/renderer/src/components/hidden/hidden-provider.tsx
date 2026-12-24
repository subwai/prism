import { HiddenSettingsDialog } from '#components/hidden/hidden-settings-dialog';
import { UnlockHiddenDialog } from '#components/hidden/unlock-hidden-dialog';
import { isDirectlyHidden, useHiddenStatus } from '#data/hidden/hidden-store';
import { folderURL } from '#data/urls';
import { useLibrary } from '#hooks/use-library';
import { useGlobalCommands } from '#keyboard/commands';
import { useShortcut } from '#keyboard/shortcuts';
import { Toast } from '@prism/design-system';
import {
  isPathHidden,
  LIBRARY_FOLDER_ID,
  nearestVisibleFolder,
  type PhotoFolder,
} from '@prism/shared';
import { createContext, type ReactNode, use, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

const TOAST_MS = 4000;

interface HiddenActions {
  hideFolder: (folder: PhotoFolder) => void;
  lock: () => void;
  openSettings: () => void;
  toggleFolderHidden: (folder: PhotoFolder) => void;
  unhideFolder: (folder: PhotoFolder) => void;
  unlockOrLock: () => void;
}

const HiddenActionsContext = createContext<HiddenActions | null>(null);

const NO_OP_ACTIONS: HiddenActions = {
  hideFolder: () => null,
  lock: () => null,
  openSettings: () => null,
  toggleFolderHidden: () => null,
  unhideFolder: () => null,
  unlockOrLock: () => null,
};

/** Actions for hiding/unhiding folders, unlocking/locking, and opening Hidden Folders settings. */
export function useHiddenActions(): HiddenActions {
  return use(HiddenActionsContext) ?? NO_OP_ACTIONS;
}

function galleryModeOf(pathname: string) {
  if (pathname.endsWith('/filmstrip')) {
    return 'filmstrip' as const;
  }
  if (pathname.endsWith('/reader')) {
    return 'reader' as const;
  }
  return 'grid' as const;
}

/**
 * Coordinates hidden-folder dialogs, menu commands, toast notices, and immediate cleanup when
 * hidden folders lock (manually or via OS sleep / screen lock).
 */
export function HiddenFoldersProvider({ children }: { children: ReactNode }) {
  const library = useLibrary();
  const status = useHiddenStatus();
  const shortcut = useShortcut();
  const navigate = useNavigate();
  const location = useLocation();
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [settingsDialog, setSettingsDialog] = useState<{ pendingHide?: PhotoFolder } | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'warning' } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const previousUnlocked = useRef(status.unlocked);
  const lastKnownHidden = useRef<string[]>(status.hiddenFolders);

  function showToast(message: string, tone: 'info' | 'warning' = 'info') {
    clearTimeout(toastTimer.current);
    setToast({ message, tone });
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }

  function leaveHiddenLocation(hiddenSet: ReadonlySet<string>) {
    const params = new URLSearchParams(location.search);
    const currentFolder = params.get('folder') ?? library.root.id;
    const preview = params.get('preview');
    const cover = params.get('cover');
    const folderNowHidden = isPathHidden(hiddenSet, currentFolder);
    const previewNowHidden =
      (preview !== null && isPathHidden(hiddenSet, preview)) ||
      (cover !== null && isPathHidden(hiddenSet, cover));
    if (!folderNowHidden && !previewNowHidden) {
      return;
    }
    const nextParams = new URLSearchParams(params);
    if (previewNowHidden || folderNowHidden) {
      nextParams.delete('preview');
      nextParams.delete('cover');
      nextParams.delete('play');
    }
    const target = folderNowHidden ? nearestVisibleFolder(hiddenSet, currentFolder) : currentFolder;
    navigate(folderURL(galleryModeOf(location.pathname), target, nextParams.toString()), {
      replace: true,
    });
  }

  function refreshLibraryAfterVisibilityChange(clearedMedia: boolean) {
    if (clearedMedia) {
      library.media.clear();
    }
    library.queries
      .invalidateQueries({
        predicate: ({ queryKey: [kind] }) =>
          kind === 'folderState' || kind === 'entry' || kind === 'fileInfo',
      })
      .catch(() => null);
    library.tree.rereadWholeTree().catch(() => null);
  }

  // Subscribe to the menu bar's "Hidden Folders Settings…" trigger.
  useEffect(() => globalThis.app.hidden.onOpenSettings(() => setSettingsDialog({})), []);

  // Clean up timers on unmount.
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // React to lock/unlock transitions (including OS sleep / screen lock auto-lock from main).
  useEffect(() => {
    if (status.unlocked) {
      lastKnownHidden.current = status.hiddenFolders;
    }
    if (previousUnlocked.current === status.unlocked) {
      return;
    }
    const wasUnlocked = previousUnlocked.current;
    previousUnlocked.current = status.unlocked;
    if (wasUnlocked && !status.unlocked) {
      leaveHiddenLocation(new Set(lastKnownHidden.current));
      refreshLibraryAfterVisibilityChange(true);
    } else if (!wasUnlocked && status.unlocked) {
      refreshLibraryAfterVisibilityChange(false);
    }
  });

  async function lock() {
    setUnlockOpen(false);
    await globalThis.app.hidden.lock().catch(() => null);
  }

  async function unlockOrLock() {
    if (status.unlocked) {
      await lock();
      return;
    }
    if (status.method === 'code') {
      if (!status.hasCode) {
        setSettingsDialog({});
        return;
      }
      setUnlockOpen(true);
      return;
    }
    const result = await globalThis.app.hidden.unlock().catch((error: unknown) => ({
      error: error instanceof Error ? error.message : 'Could not unlock hidden folders.',
      kind: 'failed' as const,
    }));
    if (result.kind === 'failed') {
      showToast(result.error, 'warning');
    }
  }

  async function applyHide(folder: PhotoFolder, hide: boolean) {
    if (folder.id === LIBRARY_FOLDER_ID) {
      return;
    }
    const result = await globalThis.app.hidden.setFolderHidden(folder.id, hide);
    switch (result.kind) {
      case 'needsCode': {
        setSettingsDialog({ pendingHide: folder });
        break;
      }
      case 'failed': {
        showToast(result.error, 'warning');
        break;
      }
      case 'updated': {
        if (hide && !result.status.unlocked) {
          leaveHiddenLocation(new Set([folder.id]));
          refreshLibraryAfterVisibilityChange(true);
          const hint = shortcut('toggleHiddenFolders');
          showToast(
            hint
              ? `Hidden “${folder.name}” · Unlock with ${hint}`
              : `Hidden “${folder.name}” · Unlock from the View menu`,
          );
        } else {
          refreshLibraryAfterVisibilityChange(false);
        }
        break;
      }
      // No default
    }
  }

  const actions: HiddenActions = {
    hideFolder: (folder) => {
      applyHide(folder, true).catch(() => null);
    },
    lock: () => {
      lock().catch(() => null);
    },
    openSettings: () => setSettingsDialog({}),
    toggleFolderHidden: (folder) => {
      if (folder.id === LIBRARY_FOLDER_ID) {
        return;
      }
      const currentlyHidden = isDirectlyHidden(status, folder.id);
      applyHide(folder, !currentlyHidden).catch(() => null);
    },
    unhideFolder: (folder) => {
      applyHide(folder, false).catch(() => null);
    },
    unlockOrLock: () => {
      unlockOrLock().catch(() => null);
    },
  };

  useGlobalCommands({
    toggleHiddenFolders: actions.unlockOrLock,
  });

  return (
    <HiddenActionsContext value={actions}>
      {children}
      {unlockOpen && (
        <UnlockHiddenDialog
          onUnlocked={() => setUnlockOpen(false)}
          onClose={() => setUnlockOpen(false)}
        />
      )}
      {settingsDialog && (
        <HiddenSettingsDialog
          status={status}
          pendingFolderName={settingsDialog.pendingHide?.name}
          onSaved={() => {
            const pending = settingsDialog.pendingHide;
            setSettingsDialog(null);
            if (pending) {
              applyHide(pending, true).catch(() => null);
            }
          }}
          onClose={() => setSettingsDialog(null)}
        />
      )}
      {toast && <Toast tone={toast.tone}>{toast.message}</Toast>}
    </HiddenActionsContext>
  );
}
