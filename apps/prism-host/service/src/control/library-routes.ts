import type { ControlHostRoleResponse } from '#control/types';
import { makePrimaryAtHost } from '#server/make-primary';
import {
  MakeMirrorAtHostRequestSchema,
  PrimaryAddressAtHostRequestSchema,
} from '#server/routes/api-schemas';
import { requireMethod, requireSuccess } from '#server/routes/guards';
import {
  changeAddressAndAnswer,
  makeMirrorAndAnswer,
  sendMirrorStatus,
} from '#server/routes/mirror';
import type { HostRouteContext, OwnerRequest, OwnerResponse } from '#server/routes/router';

// The host's role for its library, chosen by someone at the host itself. They give less than an
// owner's device does: a primary's address as typed, no key of it, and no signed record.

/** What a mirror made at the host itself calls its copy's folder, as it knows no name for it. */
const MIRROR_FOLDER_NAME = 'Photos';

/** `POST` makes this host its library's primary, while the library has none. */
export async function handleMakePrimaryRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['POST'])) {
    return;
  }
  const result = await makePrimaryAtHost(context, context.nowMs());
  if (requireSuccess(response, result)) {
    const answer: ControlHostRoleResponse = { hostRole: result.hostRole };
    response.sendJson(200, answer);
  }
}

/** `GET` says how this mirror's copy is doing, and `POST` makes this host a mirror. */
export async function handleMirrorRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['GET', 'POST'])) {
    return;
  }
  if (request.method === 'GET') {
    sendMirrorStatus(context, response);
    return;
  }
  const { primaryOrigin, ...wanted } = await request.readJson(MakeMirrorAtHostRequestSchema);
  await makeMirrorAndAnswer(context, response, {
    ...wanted,
    folderName: MIRROR_FOLDER_NAME,
    primaryKey: null,
    primaryOrigins: [primaryOrigin],
  });
}

/** `PUT` gives this mirror its primary's new address. */
export async function handlePrimaryAddressRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (requireMethod(request, response, ['PUT'])) {
    const { primaryOrigin } = await request.readJson(PrimaryAddressAtHostRequestSchema);
    await changeAddressAndAnswer(context, response, [primaryOrigin]);
  }
}
