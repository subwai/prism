// Prism Host ships on the desktop app's version, which lives in the root `package.json`, outside
// this package. Vite writes it in as `PRISM_VERSION` when it builds or tests the host, so the
// installed host needs no `package.json` to know it.
declare const PRISM_VERSION: string;

/** The Prism release this host was built from, which it reports to the desktop app. */
export const HOST_PRISM_VERSION: string = PRISM_VERSION;
