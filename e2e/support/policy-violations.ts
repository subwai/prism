import type { ElectronApplication, Page } from 'playwright-core';

// Chromium logs each script, style or file the page's Content Security Policy blocks as an
// error that names the policy. The policy only applies to the built page, so only these tests
// can see it break the window.

/** What each app's window has logged about its policy blocking something since the last check. */
const violations = new WeakMap<ElectronApplication, string[]>();

/** Starts noting what the policy of `app`'s window blocks, for `checkPolicyViolations`. */
export function watchPolicyViolations(app: ElectronApplication, page: Page) {
  const blocked: string[] = [];
  violations.set(app, blocked);
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('Content Security Policy')) {
      blocked.push(message.text());
    }
  });
}

/** Throws if the window's policy blocked anything since the last check, which a test then fails. */
export function checkPolicyViolations(app: ElectronApplication) {
  const blocked = violations.get(app) ?? [];
  const found = blocked.splice(0);
  if (found.length > 0) {
    throw new Error(`The window's Content Security Policy blocked:\n${found.join('\n')}`);
  }
}
