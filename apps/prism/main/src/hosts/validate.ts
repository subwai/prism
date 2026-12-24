import { normalizeNetworkAddress } from '#hosts/connection/validate-address';
import {
  type ApproveMassChangeInput,
  type DecideEditInput,
  DEVICE_ROLES,
  KEPT_DAYS_CHOICES,
  type KeptDaysInput,
  type MakeMirrorInput,
  type MirrorAndPrimary,
  type OpenPairingWindowInput,
  type PairHostInput,
  type RenamePairedDeviceInput,
  type RevokePairedDeviceInput,
  type SetHostLibraryRootInput,
  type UpdateHostAddressesInput,
  type UpdatePairedDeviceRoleInput,
} from '@prism/shared';
import {
  boolean,
  check,
  type GenericSchema,
  type InferOutput,
  maxLength,
  maxValue,
  minValue,
  nonEmpty,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  regex,
  safeInteger,
  safeParse,
  string,
  transform,
  trim,
} from 'valibot';

const MAX_SHORT_TEXT = 512;
const MAX_PATH_LENGTH = 32_768;
const MAX_PAIRING_CODE_LENGTH = 64;
const MIN_PORT = 1;
const MAX_PORT = 65_535;
const MIN_PAIRING_TTL_MS = 30_000;
const MAX_PAIRING_TTL_MS = 30 * 60 * 1000;

const HostIdSchema = pipe(
  string('Expected a host ID.'),
  trim(),
  nonEmpty('Expected a host ID.'),
  maxLength(MAX_SHORT_TEXT, 'Host ID is too long.'),
);

const DeviceIdSchema = pipe(
  string('Expected a device ID.'),
  trim(),
  nonEmpty('Expected a device ID.'),
  maxLength(MAX_SHORT_TEXT, 'Device ID is too long.'),
);

const DisplayNameSchema = pipe(
  string('Expected a name.'),
  trim(),
  nonEmpty('Expected a name.'),
  maxLength(MAX_SHORT_TEXT, 'Name is too long.'),
);

const HostAddressSchema = pipe(
  string('Expected a host address.'),
  trim(),
  nonEmpty('Expected a host address.'),
  maxLength(MAX_SHORT_TEXT, 'Host address is too long.'),
  check(
    (value) => normalizeNetworkAddress(value, { allowPort: false }) !== null,
    'Expected a valid hostname, IPv4, or IPv6 address.',
  ),
  transform((value) => normalizeNetworkAddress(value, { allowPort: false }) ?? value),
);

const CustomHostAddressSchema = pipe(
  string('Expected a custom hostname or IP address.'),
  trim(),
  nonEmpty('Expected a custom hostname or IP address.'),
  maxLength(MAX_SHORT_TEXT, 'Host address is too long.'),
  check(
    (value) => normalizeNetworkAddress(value, { allowPort: true }) !== null,
    'Expected a valid hostname, IPv4, or IPv6 address (with optional :port).',
  ),
  transform((value) => normalizeNetworkAddress(value, { allowPort: true }) ?? value),
);

const PortSchema = pipe(
  number('Expected a port number.'),
  safeInteger('Expected a port number.'),
  minValue(MIN_PORT, 'Port must be between 1 and 65535.'),
  maxValue(MAX_PORT, 'Port must be between 1 and 65535.'),
);

const PairingCodeSchema = pipe(
  string('Expected a pairing code.'),
  trim(),
  nonEmpty('Expected a pairing code.'),
  maxLength(MAX_PAIRING_CODE_LENGTH, 'Pairing code is too long.'),
);

const RoleSchema = picklist(DEVICE_ROLES, 'Expected a device role of owner, member, or viewer.');

const HostPathSchema = pipe(
  string('Expected a folder path.'),
  nonEmpty('Expected a folder path.'),
  maxLength(MAX_PATH_LENGTH, 'Folder path is too long.'),
);

const NullableHostPathSchema = nullable(HostPathSchema);

const PairingTtlSchema = pipe(
  number('Expected a pairing window duration in milliseconds.'),
  safeInteger('Expected a pairing window duration in milliseconds.'),
  minValue(MIN_PAIRING_TTL_MS, 'Pairing window duration is too short.'),
  maxValue(MAX_PAIRING_TTL_MS, 'Pairing window duration is too long.'),
);

const PairHostInputSchema: GenericSchema<unknown, PairHostInput> = object(
  {
    address: HostAddressSchema,
    code: PairingCodeSchema,
    customAddress: optional(nullable(CustomHostAddressSchema)),
    deviceName: optional(DisplayNameSchema),
    port: PortSchema,
  },
  'Invalid pairing request.',
);

const OpenPairingWindowInputSchema: GenericSchema<unknown, OpenPairingWindowInput> = object(
  {
    hostId: HostIdSchema,
    role: RoleSchema,
    ttlMs: optional(PairingTtlSchema),
  },
  'Invalid pairing window request.',
);

const RenamePairedDeviceInputSchema: GenericSchema<unknown, RenamePairedDeviceInput> = object(
  {
    deviceId: DeviceIdSchema,
    hostId: HostIdSchema,
    name: DisplayNameSchema,
  },
  'Invalid device rename request.',
);

const UpdatePairedDeviceRoleInputSchema: GenericSchema<unknown, UpdatePairedDeviceRoleInput> =
  object(
    {
      deviceId: DeviceIdSchema,
      hostId: HostIdSchema,
      role: RoleSchema,
    },
    'Invalid device role request.',
  );

const DecideEditInputSchema: GenericSchema<unknown, DecideEditInput> = object(
  {
    decision: picklist(['apply', 'set-aside']),
    hostId: HostIdSchema,
    opId: pipe(string(), regex(/^[0-9a-f]{32}$/u)),
  },
  'Invalid decision on a waiting edit.',
);

const MakeMirrorInputSchema: GenericSchema<unknown, MakeMirrorInput> = object(
  {
    hostId: HostIdSchema,
    isExistingCopy: boolean(),
    location: HostPathSchema,
    primaryHostId: HostIdSchema,
  },
  'Invalid mirror request.',
);

const MirrorAndPrimarySchema: GenericSchema<unknown, MirrorAndPrimary> = object(
  { hostId: HostIdSchema, primaryHostId: HostIdSchema },
  'Invalid request about a mirror and its primary.',
);

const ApproveMassChangeInputSchema: GenericSchema<unknown, ApproveMassChangeInput> = object(
  {
    hostId: HostIdSchema,
    throughSequence: pipe(number(), safeInteger(), minValue(0)),
  },
  'Invalid approval of a mirror’s change.',
);

const KeptDaysInputSchema: GenericSchema<unknown, KeptDaysInput> = object(
  { hostId: HostIdSchema, keptDays: picklist(KEPT_DAYS_CHOICES) },
  'Invalid number of days to keep files.',
);

const RevokePairedDeviceInputSchema: GenericSchema<unknown, RevokePairedDeviceInput> = object(
  {
    deviceId: DeviceIdSchema,
    hostId: HostIdSchema,
  },
  'Invalid device revoke request.',
);

const SetHostLibraryRootInputSchema: GenericSchema<unknown, SetHostLibraryRootInput> = object(
  {
    hostId: HostIdSchema,
    path: HostPathSchema,
  },
  'Invalid library root request.',
);

const UpdateHostAddressesInputSchema: GenericSchema<unknown, UpdateHostAddressesInput> = object(
  {
    customAddress: optional(nullable(CustomHostAddressSchema)),
    hostId: HostIdSchema,
    port: optional(PortSchema),
  },
  'Invalid host address update.',
);

function parseOrThrow<Schema extends GenericSchema>(
  schema: Schema,
  value: unknown,
): InferOutput<Schema> {
  const result = safeParse(schema, value);
  if (!result.success) {
    throw new Error(result.issues[0].message);
  }
  return result.output;
}

export function parseHostId(value: unknown): string {
  return parseOrThrow(HostIdSchema, value);
}

export function parseNullableHostPath(value: unknown): string | null {
  return parseOrThrow(NullableHostPathSchema, value);
}

export function parsePairHostInput(value: unknown): PairHostInput {
  return parseOrThrow(PairHostInputSchema, value);
}

export function parseOpenPairingWindowInput(value: unknown): OpenPairingWindowInput {
  return parseOrThrow(OpenPairingWindowInputSchema, value);
}

export function parseRenamePairedDeviceInput(value: unknown): RenamePairedDeviceInput {
  return parseOrThrow(RenamePairedDeviceInputSchema, value);
}

export function parseUpdatePairedDeviceRoleInput(value: unknown): UpdatePairedDeviceRoleInput {
  return parseOrThrow(UpdatePairedDeviceRoleInputSchema, value);
}

export function parseDecideEditInput(value: unknown): DecideEditInput {
  return parseOrThrow(DecideEditInputSchema, value);
}

export function parseMakeMirrorInput(value: unknown): MakeMirrorInput {
  return parseOrThrow(MakeMirrorInputSchema, value);
}

export function parseMirrorAndPrimary(value: unknown): MirrorAndPrimary {
  return parseOrThrow(MirrorAndPrimarySchema, value);
}

export function parseApproveMassChangeInput(value: unknown): ApproveMassChangeInput {
  return parseOrThrow(ApproveMassChangeInputSchema, value);
}

export function parseKeptDaysInput(value: unknown): KeptDaysInput {
  return parseOrThrow(KeptDaysInputSchema, value);
}

export function parseRevokePairedDeviceInput(value: unknown): RevokePairedDeviceInput {
  return parseOrThrow(RevokePairedDeviceInputSchema, value);
}

export function parseSetHostLibraryRootInput(value: unknown): SetHostLibraryRootInput {
  return parseOrThrow(SetHostLibraryRootInputSchema, value);
}

export function parseUpdateHostAddressesInput(value: unknown): UpdateHostAddressesInput {
  return parseOrThrow(UpdateHostAddressesInputSchema, value);
}
