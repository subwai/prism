import { DEVICE_ROLES, type DeviceRole } from '#hosts';

/** What each role a paired device can have is called. */
export const DEVICE_ROLE_LABELS: Record<DeviceRole, string> = {
  member: 'Member',
  owner: 'Owner',
  viewer: 'Viewer',
};

/** The roles a paired device can have, to choose from in a menu. */
export const DEVICE_ROLE_OPTIONS = DEVICE_ROLES.map((role) => ({
  label: DEVICE_ROLE_LABELS[role],
  value: role,
}));
