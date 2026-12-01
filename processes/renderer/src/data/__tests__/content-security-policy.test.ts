import { allowInlineScripts, contentSecurityPolicy } from '../content-security-policy.ts';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';

/** The policy source for an inline script whose text is `body`, as browsers compute it. */
function sourceFor(body: string) {
  return `'sha256-${createHash('sha256').update(body).digest('base64')}'`;
}

test('the built page allows no inline scripts, and connects only to itself', () => {
  const policy = contentSecurityPolicy({ isDevelopment: false });
  expect(policy).toContain("script-src 'self';");
  expect(policy).toContain("connect-src 'self';");
});

test('the development server may add inline scripts, and update over a WebSocket', () => {
  const policy = contentSecurityPolicy({ isDevelopment: true });
  expect(policy).toContain("script-src 'self' 'unsafe-inline';");
  expect(policy).toContain("connect-src 'self' ws://localhost:* ws://127.0.0.1:*;");
});

test('a built page allows exactly the inline scripts it holds', async () => {
  const page = [
    '<html><head>',
    `<meta http-equiv="Content-Security-Policy" content="default-src &#x27;self&#x27;"/>`,
    '</head><body>',
    '<script>window.started = true;</script>',
    '<script type="module" async="">import "/assets/app.js";</script>',
    '<script src="/assets/other.js"></script>',
    '</body></html>',
  ].join('');

  const built = await allowInlineScripts(page);

  const scriptSources = [
    "'self'",
    sourceFor('window.started = true;'),
    sourceFor('import "/assets/app.js";'),
  ];
  expect(built).toContain(`script-src ${scriptSources.join(' ')};`);
  expect(built).toContain('<script src="/assets/other.js"></script>');
});

test('a page with no policy to add its scripts to fails the build', async () => {
  await expect(allowInlineScripts('<script>start();</script>')).rejects.toThrow(
    'no Content Security Policy',
  );
});
