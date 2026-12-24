import { becomeMirror, type BecomeMirrorOptions } from '#mirror/become-mirror';
import type { HostRoleContext, NewRoleResult } from '#server/host-role-context';

/** Which primary to mirror, and where to put the copy. */
export type WantedMirror = Pick<
  BecomeMirrorOptions,
  'code' | 'folderName' | 'isExistingCopy' | 'location' | 'primaryKey' | 'primaryOrigins'
>;

/**
 * Makes this read-only host a mirror of a library's primary, and opens its library again as a
 * mirror's. An owner's device asks for it over the network, and Prism Host's own window through
 * the control API.
 */
export async function makeMirror(
  context: HostRoleContext,
  wanted: WantedMirror,
): Promise<NewRoleResult> {
  const host = context.getHostIdentity();
  if (host.role !== 'read-only') {
    const message = `This host is already the library’s ${host.role}.`;
    return { kind: 'error', message, status: 409 };
  }
  const result = await becomeMirror({
    ...wanted,
    allowedRoots: context.allowedBrowseRoots,
    db: context.db,
    host,
    prismVersion: context.prismVersion,
  });
  if (result.kind === 'error') {
    return result;
  }
  const updated = context.refreshHostIdentity();
  await context.onLibraryConfigured(updated);
  context.logBuffer?.info(
    'library',
    `This host now mirrors ${result.primaryOrigin} into ${result.folder}.`,
  );
  context.onHostStateChanged();
  return { hostRole: updated.role, kind: 'ok' };
}
