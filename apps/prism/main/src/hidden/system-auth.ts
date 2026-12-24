import { authenticateUser, canAuthenticateUser, type SystemAuthOutcome } from '@prism/fs-native';

/** Platform-specific user verification, injectable so tests never pop real OS sheets. */
export interface SystemAuthenticator {
  /** Whether the operating system supports verifying the signed-in user on this computer. */
  isAvailable: () => boolean;
  /** Human-readable platform label shown in settings and prompts. */
  label: () => string;
  /** Prompts the user to verify through the operating system. */
  authenticate: (reason: string) => Promise<SystemAuthOutcome>;
}

/** Platform-appropriate label for native OS authentication. */
function systemAuthLabelFor(platform: NodeJS.Platform = process.platform): string {
  switch (platform) {
    case 'darwin': {
      return 'Touch ID or Mac Password';
    }
    case 'win32': {
      return 'Windows Hello or Password';
    }
    default: {
      return 'System Password';
    }
  }
}

/** Production system authenticator backed by `@prism/fs-native`. */
export function defaultSystemAuthenticator(): SystemAuthenticator {
  const label = systemAuthLabelFor(process.platform);
  return {
    authenticate: (reason) => authenticateUser(reason),
    isAvailable: () => canAuthenticateUser(),
    label: () => label,
  };
}
