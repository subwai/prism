import { HiddenSettingsDialog } from '#components/hidden/hidden-settings-dialog';
import { UnlockHiddenDialog } from '#components/hidden/unlock-hidden-dialog';
import {
  type HiddenLockTransition,
  isDirectlyHidden,
  onHiddenLockTransition,
  useHiddenStatus,
} from '#data/hidden/hidden-store';
import { folderURL } from '#data/urls';
import { useLibrary } from '#hooks/use-library';
import { useGlobalCommands } from '#keyboard/commands';
import { useShortcutLabel } from '#keyboard/shortcuts';
import { Toast } from '@prism/design-system';
import {
  isPathHidden,
  LIBRARY_FOLDER_ID,
  nearestVisibleFolder,
  type PhotoFolder,
} from '@prism/shared';
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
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

const GALLERY_MODES = ['filmstrip', 'reader'] as const;

function galleryModeOf(pathname: string) {
  return GALLERY_MODES.find((mode) => pathname.endsWith(`/${mode}`)) ?? 'grid';
}

/**
 * Coordinates hidden-folder dialogs, menu commands, toast notices, and immediate cleanup when
 * hidden folders lock (manually or via OS sleep / screen lock).
 */
export function HiddenFoldersProvider({ children }: { children: ReactNode }) {
  const library = useLibrary();
  const status = useHiddenStatus();
  const shortcutLabel = useShortcutLabel();
  const navigate = useNavigate();
  const location = useLocation();
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [settingsDialog, setSettingsDialog] = useState<{ pendingHide?: PhotoFolder } | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'warning' } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function showToast(message: string, tone: 'info' | 'warning' = 'info') {
    clearTimeout(toastTimer.current);
    setToast({ message, tone });
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }

  function leaveHiddenLocation(hiddenSet: ReadonlySet<string>) {
    const params = new URLSearchParams(location.search);
    const currentFolder = params.get('folder') ?? library.root.id;
    const folderNowHidden = isPathHidden(hiddenSet, currentFolder);
    const previewNowHidden = [params.get('preview'), params.get('cover')].some(
      (id) => id !== null && isPathHidden(hiddenSet, id),
    );
    if (!folderNowHidden && !previewNowHidden) {
      return;
    }
    params.delete('play');
    const target = folderNowHidden ? nearestVisibleFolder(hiddenSet, currentFolder) : currentFolder;
    navigate(folderURL(galleryModeOf(location.pathname), target, params.toString()), {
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
          kind === 'folderState' ||
          kind === 'entry' ||
          kind === 'fileInfo' ||
          kind === 'adjustments',
      })
      .catch(() => null);
    library.tree.rereadWholeTree().catch(() => null);
  }

  // Subscribe to the menu bar's "Hidden Folders Settings…" trigger.
  useEffect(() => globalThis.app.hidden.onOpenSettings(() => setSettingsDialog({})), []);

  // Clean up timers on unmount.
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // React to lock/unlock transitions (including OS sleep / screen lock auto-lock from main).
  const handleLockTransition = useEffectEvent((transition: HiddenLockTransition) => {
    const locked = transition.kind === 'locked';
    if (locked) {
      leaveHiddenLocation(new Set(transition.hiddenFolders));
    }
    refreshLibraryAfterVisibilityChange(locked);
  });
  useEffect(() => onHiddenLockTransition(handleLockTransition), []);

  function lock() {
    setUnlockOpen(false);
    globalThis.app.hidden.lock().catch(() => null);
  }

  async function unlockOrLock() {
    if (status.unlocked) {
      lock();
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
        const hidWhileLocked = hide && !result.status.unlocked;
        if (hidWhileLocked) {
          leaveHiddenLocation(new Set([folder.id]));
          const hint = shortcutLabel('toggleHiddenFolders');
          showToast(
            hint
              ? `Hidden “${folder.name}” · Unlock with ${hint}`
              : `Hidden “${folder.name}” · Unlock from the View menu`,
          );
        }
        refreshLibraryAfterVisibilityChange(hidWhileLocked);
        break;
      }
      // No default
    }
  }

  const actions: HiddenActions = {
    hideFolder: (folder) => {
      applyHide(folder, true).catch(() => null);
    },
    lock,
    openSettings: () => setSettingsDialog({}),
    toggleFolderHidden: (folder) => {
      applyHide(folder, !isDirectlyHidden(status, folder.id)).catch(() => null);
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
