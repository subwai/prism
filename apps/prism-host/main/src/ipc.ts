import type { HostSupervisor } from '#supervisor/host-supervisor';
import type { SettingsWindowController } from '#window';
import { HOST_APP_CHANNELS, type HostAppState } from '@prism/host-ipc';
import {
  ApproveMassChangeRequestSchema,
  ControlResetOwnershipRequestSchema,
  MakeMirrorAtHostRequestSchema,
  OpenPairingWindowRequestSchema,
  PersistedHostSettingsSchema,
  PrimaryAddressAtHostRequestSchema,
  RenameDeviceRequestSchema,
  SetLibraryRootRequestSchema,
  UpdateDeviceRoleRequestSchema,
} from '@prism/host-service/control';
import {
  DeviceRoleSchema,
  HostFolderBrowseRequestSchema,
  NoteDecisionRequestSchema,
} from '@prism/sync';
import { app, clipboard, ipcMain, systemPreferences } from 'electron';
import { boolean, maxLength, nonEmpty, object, optional, parse, pipe, string } from 'valibot';

const DeviceIdSchema = pipe(string(), nonEmpty(), maxLength(256));
const CopyTextSchema = pipe(string(), maxLength(1_000_000));
const RenameDeviceIpcSchema = object({
  deviceId: DeviceIdSchema,
  name: RenameDeviceRequestSchema.entries.name,
});
const UpdateDeviceRoleIpcSchema = object({
  deviceId: DeviceIdSchema,
  role: DeviceRoleSchema,
});
const OptionalResetOwnershipIpcSchema = optional(ControlResetOwnershipRequestSchema);

function readAccentColor(): string | null {
  try {
    const color = systemPreferences.getAccentColor();
    return /^[\da-f]{8}$/iu.test(color) ? `#${color}` : null;
  } catch {
    return null;
  }
}

/** Reads whether the desktop app is currently registered to start automatically at OS sign-in. */
export function readStartOnLogin(): boolean {
  try {
    return app.getLoginItemSettings().openAtLogin;
  } catch {
    return false;
  }
}

function applyStartOnLogin(enabled: boolean): boolean {
  try {
    app.setLoginItemSettings({ openAtLogin: enabled });
    return app.getLoginItemSettings().openAtLogin;
  } catch {
    return enabled;
  }
}

/**
 * Registers validated `ipcMain` handlers for `window.hostApp` and forwards live supervisor state
 * and OS accent-color updates to the settings window whenever it is open.
 */
export function registerIpcHandlers(options: {
  supervisor: HostSupervisor;
  windowController: SettingsWindowController;
}): () => void {
  const { supervisor, windowController } = options;

  const sendState = (state: HostAppState): void => {
    windowController.window?.webContents.send(HOST_APP_CHANNELS.stateChanged, state);
  };
  const sendAccent = (): void => {
    windowController.window?.webContents.send(
      HOST_APP_CHANNELS.accentColorChanged,
      readAccentColor(),
    );
  };

  ipcMain.handle(HOST_APP_CHANNELS.getState, () => supervisor.getState());
  ipcMain.handle(HOST_APP_CHANNELS.accentColor, () => readAccentColor());
  ipcMain.handle(HOST_APP_CHANNELS.startHost, () => supervisor.start());
  ipcMain.handle(HOST_APP_CHANNELS.stopHost, () => supervisor.stop());
  ipcMain.handle(HOST_APP_CHANNELS.restartHost, () => supervisor.restart());
  ipcMain.handle(HOST_APP_CHANNELS.openPairingWindow, (_event, rawInput: unknown) => {
    const input = parse(OpenPairingWindowRequestSchema, rawInput);
    return supervisor.runControlAction((client) => client.openPairingWindow(input));
  });
  ipcMain.handle(HOST_APP_CHANNELS.closePairingWindow, () =>
    supervisor.runControlAction((client) => client.closePairingWindow()),
  );
  ipcMain.handle(HOST_APP_CHANNELS.renameDevice, (_event, rawInput: unknown) => {
    const input = parse(RenameDeviceIpcSchema, rawInput);
    return supervisor.runControlAction((client) => client.renameDevice(input));
  });
  ipcMain.handle(HOST_APP_CHANNELS.updateDeviceRole, (_event, rawInput: unknown) => {
    const input = parse(UpdateDeviceRoleIpcSchema, rawInput);
    parse(UpdateDeviceRoleRequestSchema, { role: input.role });
    return supervisor.runControlAction((client) => client.updateDeviceRole(input));
  });
  ipcMain.handle(HOST_APP_CHANNELS.revokeDevice, (_event, rawDeviceId: unknown) => {
    const deviceId = parse(DeviceIdSchema, rawDeviceId);
    return supervisor.runControlAction((client) => client.revokeDevice(deviceId));
  });
  ipcMain.handle(HOST_APP_CHANNELS.resetOwnership, (_event, rawInput: unknown) => {
    const input = parse(OptionalResetOwnershipIpcSchema, rawInput);
    return supervisor.runControlAction((client) => client.resetOwnership(input));
  });
  ipcMain.handle(HOST_APP_CHANNELS.browseFolders, (_event, rawPath: unknown) => {
    const { path } = parse(HostFolderBrowseRequestSchema, { path: rawPath });
    return supervisor.runControlAction((client) => client.browseFolders(path), {
      refreshStatus: false,
    });
  });
  ipcMain.handle(HOST_APP_CHANNELS.setLibraryRoot, (_event, rawPath: unknown) => {
    const { path } = parse(SetLibraryRootRequestSchema, { path: rawPath });
    return supervisor.runControlAction((client) => client.setLibraryRoot(path));
  });
  ipcMain.handle(HOST_APP_CHANNELS.makePrimary, () =>
    supervisor.runControlAction((client) => client.makePrimary()),
  );
  ipcMain.handle(HOST_APP_CHANNELS.makeMirror, (_event, rawWanted: unknown) => {
    const wanted = parse(MakeMirrorAtHostRequestSchema, rawWanted);
    return supervisor.runControlAction((client) => client.makeMirror(wanted));
  });
  ipcMain.handle(HOST_APP_CHANNELS.changePrimaryAddress, (_event, rawOrigin: unknown) => {
    const { primaryOrigin } = parse(PrimaryAddressAtHostRequestSchema, {
      primaryOrigin: rawOrigin,
    });
    return supervisor.runControlAction((client) => client.changePrimaryAddress(primaryOrigin));
  });
  ipcMain.handle(HOST_APP_CHANNELS.getMirrorStatus, () =>
    supervisor.runControlAction((client) => client.getMirrorStatus(), { refreshStatus: false }),
  );
  ipcMain.handle(HOST_APP_CHANNELS.approveMassChange, (_event, rawSequence: unknown) => {
    const { throughSequence } = parse(ApproveMassChangeRequestSchema, {
      throughSequence: rawSequence,
    });
    return supervisor.runControlAction((client) => client.approveMassChange(throughSequence));
  });
  ipcMain.handle(HOST_APP_CHANNELS.getNotesForOwner, () =>
    supervisor.runControlAction((client) => client.getNotesForOwner(), { refreshStatus: false }),
  );
  ipcMain.handle(HOST_APP_CHANNELS.decideNote, (_event, rawDecision: unknown) => {
    const decision = parse(NoteDecisionRequestSchema, rawDecision);
    return supervisor.runControlAction((client) => client.decideNote(decision));
  });
  ipcMain.handle(HOST_APP_CHANNELS.updateSettings, (_event, rawPatch: unknown) => {
    const patch = parse(PersistedHostSettingsSchema, rawPatch);
    return supervisor.runControlAction((client) => client.updateSettings(patch));
  });
  ipcMain.handle(HOST_APP_CHANNELS.clearThumbnails, () =>
    supervisor.runControlAction((client) => client.clearThumbnails()),
  );
  ipcMain.handle(HOST_APP_CHANNELS.setStartOnLogin, (_event, rawEnabled: unknown) => {
    const enabled = parse(boolean(), rawEnabled);
    const applied = applyStartOnLogin(enabled);
    supervisor.setStartOnLogin(applied);
    return { startOnLogin: applied };
  });
  ipcMain.handle(HOST_APP_CHANNELS.copyText, (_event, rawText: unknown) => {
    clipboard.writeText(parse(CopyTextSchema, rawText));
  });
  ipcMain.handle(HOST_APP_CHANNELS.clearLogsView, () => {
    supervisor.clearLogsView();
  });

  const unsubscribeSupervisor = supervisor.subscribe(sendState);
  let notificationId: number | null = null;
  if (process.platform === 'darwin') {
    notificationId = systemPreferences.subscribeNotification(
      'AppleColorPreferencesChangedNotification',
      sendAccent,
    );
  } else {
    systemPreferences.on('accent-color-changed', sendAccent);
  }

  return () => {
    unsubscribeSupervisor();
    if (process.platform === 'darwin' && notificationId !== null) {
      systemPreferences.unsubscribeNotification(notificationId);
    } else if (process.platform !== 'darwin') {
      systemPreferences.off('accent-color-changed', sendAccent);
    }
    for (const channel of Object.values(HOST_APP_CHANNELS)) {
      ipcMain.removeHandler(channel);
    }
  };
}
