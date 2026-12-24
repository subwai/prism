import {
  atomicWriteJson,
  cloneSavedHost,
  defaultDeviceName,
  IDENTITY_FILE,
  readJsonFile,
  SAVED_HOSTS_FILE,
  SAVED_HOSTS_VERSION,
  SavedHostsFileSchema,
  StoredIdentitySchema,
  validateSavedMacAddress,
} from '#hosts/store-files';
import { Listeners, type LocalDeviceInfo, OneAfterAnother, type SavedHost } from '@prism/shared';
import { fingerprintCertificate, generateDeviceIdentity } from '@prism/sync';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { safeParse } from 'valibot';

/** This computer's persisted Ed25519 TLS identity used for mTLS and PAKE pairing. */
export interface StoredDeviceIdentity {
  certificatePem: string;
  deviceId: string;
  deviceName: string;
  fingerprint: string;
  privateKeyPem: string;
  publicKeyDerBase64: string;
}

/** Partial update applied to a saved host's remembered addresses or port. */
export interface HostAddressPatch {
  custom?: string | null;
  local?: string | null;
  port?: number;
  public?: string | null;
}

/** Partial update applied to a saved host's metadata after talking to it. */
export interface HostMetadataPatch {
  displayName?: string;
  hostRole?: SavedHost['hostRole'];
  lanMacAddress?: string | null;
  lastConnectedMs?: number | null;
  libraryId?: string | null;
  libraryName?: string | null;
  role?: SavedHost['role'];
}

function normalizePatchAddress(value: string | null | undefined): string | null | undefined {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Persists this computer's client TLS identity and its list of paired Prism Hosts in one
 * directory, serializing every write through a single writer with atomic temp-file renames.
 */
export class HostStore {
  private readonly directory: string;
  private readonly generateIdentity: typeof generateDeviceIdentity;
  private readonly isDevelopmentBuild: boolean;
  private readonly writes = new OneAfterAnother();
  private readonly savedHostsListeners = new Listeners<SavedHost[]>();
  private identityCache: StoredDeviceIdentity | null = null;
  private hostsCache: SavedHost[] | null = null;

  /**
   * `isDevelopmentBuild` marks the name this computer first pairs under with "(dev)": a
   * development build has a key of its own, so a host lists it apart from the installed app.
   */
  constructor(
    directory: string,
    options: {
      generateIdentity?: typeof generateDeviceIdentity;
      isDevelopmentBuild?: boolean;
    } = {},
  ) {
    this.directory = directory;
    this.generateIdentity = options.generateIdentity ?? generateDeviceIdentity;
    this.isDevelopmentBuild = options.isDevelopmentBuild ?? false;
  }

  private identityPath(): string {
    return path.join(this.directory, IDENTITY_FILE);
  }
  /** Path to this computer's client TLS identity file (for `host-worker` to read directly). */
  get identityFilePath(): string {
    return this.identityPath();
  }
  private savedHostsPath(): string {
    return path.join(this.directory, SAVED_HOSTS_FILE);
  }
  /** Subscribes to changes in the saved hosts list; returns the unsubscribe function. */
  onSavedHostsChange(listener: (hosts: SavedHost[]) => void): () => void {
    return this.savedHostsListeners.add(listener);
  }
  /** Waits until every queued write has finished on disk. */
  flush(): Promise<unknown> {
    return this.writes.done();
  }

  /** Returns this computer's TLS identity, creating and saving one on first use. */
  getOrCreateIdentity(): Promise<StoredDeviceIdentity> {
    if (this.identityCache) {
      return Promise.resolve({ ...this.identityCache });
    }
    return this.writes.run(async () => {
      if (this.identityCache) {
        return { ...this.identityCache };
      }
      const existing = await readJsonFile(this.identityPath());
      if (existing !== undefined) {
        const parsed = safeParse(StoredIdentitySchema, existing);
        if (!parsed.success) {
          throw new Error('Saved device identity file is invalid.');
        }
        const certFingerprint = fingerprintCertificate(parsed.output.certificatePem);
        if (certFingerprint !== parsed.output.fingerprint) {
          throw new Error('Saved device certificate does not match its fingerprint.');
        }
        this.identityCache = parsed.output;
        return { ...parsed.output };
      }

      const deviceId = randomUUID();
      const deviceName = defaultDeviceName({ isDevelopmentBuild: this.isDevelopmentBuild });
      const generated = this.generateIdentity({ commonName: `prism-client-${deviceId}` });
      const created: StoredDeviceIdentity = {
        certificatePem: generated.certificatePem,
        deviceId,
        deviceName,
        fingerprint: generated.fingerprint,
        privateKeyPem: generated.privateKeyPem,
        publicKeyDerBase64: Buffer.from(generated.publicKeyDer).toString('base64'),
      };
      await atomicWriteJson(this.identityPath(), created, { privateFile: true });
      this.identityCache = created;
      return { ...created };
    });
  }

  /** Returns the renderer-safe public identity of this computer. */
  async getLocalDeviceInfo(): Promise<LocalDeviceInfo> {
    const identity = await this.getOrCreateIdentity();
    return {
      deviceId: identity.deviceId,
      deviceName: identity.deviceName,
      fingerprint: identity.fingerprint,
    };
  }

  private async loadSavedHostsLocked(): Promise<SavedHost[]> {
    if (this.hostsCache !== null) {
      return this.hostsCache;
    }
    const existing = await readJsonFile(this.savedHostsPath());
    if (existing === undefined) {
      this.hostsCache = [];
      return this.hostsCache;
    }
    const parsed = safeParse(SavedHostsFileSchema, existing);
    if (!parsed.success) {
      throw new Error('Saved hosts file is invalid.');
    }
    this.hostsCache = parsed.output.hosts.map((host) => cloneSavedHost(host));
    return this.hostsCache;
  }

  private async persistHostsLocked(nextHosts: SavedHost[]): Promise<void> {
    await atomicWriteJson(this.savedHostsPath(), {
      hosts: nextHosts,
      version: SAVED_HOSTS_VERSION,
    });
    this.hostsCache = nextHosts.map((host) => cloneSavedHost(host));
    this.savedHostsListeners.tell(this.hostsCache.map((host) => cloneSavedHost(host)));
  }

  /** Lists all saved paired hosts. */
  async listSavedHosts(): Promise<SavedHost[]> {
    if (this.hostsCache !== null) {
      await this.writes.done();
      return this.hostsCache.map((host) => cloneSavedHost(host));
    }
    return this.writes.run(async () => {
      const hosts = await this.loadSavedHostsLocked();
      return hosts.map((host) => cloneSavedHost(host));
    });
  }

  /** Looks up one saved host by its `hostId`, or `undefined` if not paired. */
  async getSavedHost(hostId: string): Promise<SavedHost | undefined> {
    const hosts = await this.listSavedHosts();
    return hosts.find((host) => host.hostId === hostId);
  }

  /** Inserts or replaces a saved host record and writes the file atomically. */
  upsertSavedHost(host: SavedHost): Promise<SavedHost> {
    const validatedMac = validateSavedMacAddress(host.lanMacAddress);
    return this.writes.run(async () => {
      const current = await this.loadSavedHostsLocked();
      const index = current.findIndex((existing) => existing.hostId === host.hostId);
      const saved = cloneSavedHost({ ...host, lanMacAddress: validatedMac });
      const next =
        index === -1
          ? [...current, saved]
          : current.map((existing, idx) => (idx === index ? saved : existing));
      await this.persistHostsLocked(next);
      return cloneSavedHost(saved);
    });
  }

  /** Updates a saved host's remembered addresses or port; throws if the host is unknown. */
  updateHostAddresses(hostId: string, patch: HostAddressPatch): Promise<SavedHost> {
    return this.writes.run(async () => {
      const current = await this.loadSavedHostsLocked();
      const existing = current.find((host) => host.hostId === hostId);
      if (!existing) {
        throw new Error(`Unknown saved host: ${hostId}`);
      }
      const custom = normalizePatchAddress(patch.custom);
      const local = normalizePatchAddress(patch.local);
      const publicAddress = normalizePatchAddress(patch.public);
      const updated: SavedHost = {
        ...existing,
        addresses: {
          custom: custom === undefined ? existing.addresses.custom : custom,
          local: local === undefined ? existing.addresses.local : local,
          public: publicAddress === undefined ? existing.addresses.public : publicAddress,
        },
        port: patch.port ?? existing.port,
      };
      const unchanged =
        updated.port === existing.port &&
        updated.addresses.local === existing.addresses.local &&
        updated.addresses.public === existing.addresses.public &&
        updated.addresses.custom === existing.addresses.custom;
      if (unchanged) {
        return cloneSavedHost(existing);
      }
      await this.persistHostsLocked(
        current.map((host) => (host.hostId === hostId ? updated : host)),
      );
      return cloneSavedHost(updated);
    });
  }

  /** Updates a saved host's metadata if present; skips disk writes when nothing changed. */
  updateHostMetadata(hostId: string, patch: HostMetadataPatch): Promise<SavedHost | undefined> {
    const validatedMac = validateSavedMacAddress(patch.lanMacAddress);
    return this.writes.run(async () => {
      const current = await this.loadSavedHostsLocked();
      const existing = current.find((host) => host.hostId === hostId);
      if (!existing) {
        return;
      }
      const nextLanMac = validatedMac ?? existing.lanMacAddress;
      const updated = cloneSavedHost({
        ...existing,
        displayName: patch.displayName ?? existing.displayName,
        hostRole: patch.hostRole ?? existing.hostRole,
        lanMacAddress: nextLanMac,
        lastConnectedMs:
          patch.lastConnectedMs === undefined ? existing.lastConnectedMs : patch.lastConnectedMs,
        libraryId: patch.libraryId === undefined ? existing.libraryId : patch.libraryId,
        libraryName: patch.libraryName === undefined ? existing.libraryName : patch.libraryName,
        role: patch.role ?? existing.role,
      });
      const unchanged =
        updated.displayName === existing.displayName &&
        updated.hostRole === existing.hostRole &&
        updated.lanMacAddress === existing.lanMacAddress &&
        updated.lastConnectedMs === existing.lastConnectedMs &&
        updated.libraryId === existing.libraryId &&
        updated.libraryName === existing.libraryName &&
        updated.role === existing.role;
      if (unchanged) {
        return cloneSavedHost(existing);
      }
      await this.persistHostsLocked(
        current.map((host) => (host.hostId === hostId ? updated : host)),
      );
      return cloneSavedHost(updated);
    });
  }

  /** Removes a saved host by `hostId`, returning whether a host was removed. */
  removeSavedHost(hostId: string): Promise<boolean> {
    return this.writes.run(async () => {
      const current = await this.loadSavedHostsLocked();
      const next = current.filter((host) => host.hostId !== hostId);
      if (next.length === current.length) {
        return false;
      }
      await this.persistHostsLocked(next);
      return true;
    });
  }
}
