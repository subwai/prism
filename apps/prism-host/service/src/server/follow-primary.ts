import { followNewPrimary, type FollowNewPrimaryResult } from '#mirror/primary/follow-new-primary';
import type { FollowPrimaryRequest } from '#server/routes/api-schemas';
import type { HostRouteContext } from '#server/routes/router';

/** Has this host follow the library's new primary, and check at once what it has. */
export async function followPrimary(
  context: HostRouteContext,
  request: FollowPrimaryRequest,
): Promise<FollowNewPrimaryResult> {
  const result = await followNewPrimary({
    ...request,
    db: context.db,
    host: context.getHostIdentity(),
    library: context.getLibraryRuntime(),
    prismVersion: context.prismVersion,
  });
  if (result.kind === 'ok') {
    await context.onLibraryConfigured(context.refreshHostIdentity());
    context.getLibraryRuntime()?.mirror?.checkAgain();
    context.logBuffer?.info('library', `This host now mirrors ${result.primaryOrigin}.`);
    context.onHostStateChanged();
  }
  return result;
}
