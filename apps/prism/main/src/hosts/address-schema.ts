import { NonEmptyShortText } from '@prism/sync';
import { nullable, object } from 'valibot';

/** A paired host's remembered addresses, as a file or a message between processes holds them. */
export const HostAddressesSchema = object({
  custom: nullable(NonEmptyShortText),
  local: nullable(NonEmptyShortText),
  public: nullable(NonEmptyShortText),
});
