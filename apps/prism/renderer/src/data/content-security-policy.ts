// The page's Content Security Policy (CSP): the rules that say where the window may load scripts,
// styles, images and videos from. The root route sets it in a meta tag. docs/architecture.md
// says why each rule is there.

interface PolicyOptions {
  /** Whether the page is served by Vite's development server rather than built. */
  isDevelopment: boolean;
  /** Hashes of the inline scripts the built page may run, as `'sha256-…'` sources. */
  scriptHashes?: string[];
}

/** The page's policy, as the content of its meta tag. */
export function contentSecurityPolicy({ isDevelopment, scriptHashes = [] }: PolicyOptions) {
  // Vite's development server adds inline scripts of its own, such as Fast Refresh's, and its
  // updates come over a WebSocket.
  const inlineScripts = isDevelopment ? ["'unsafe-inline'"] : [];
  const directives = {
    'base-uri': ["'none'"],
    'connect-src': ["'self'", ...(isDevelopment ? ['ws://localhost:*', 'ws://127.0.0.1:*'] : [])],
    'default-src': ["'self'"],
    'form-action': ["'self'"],
    'img-src': ["'self'", 'media:', 'blob:'],
    'media-src': ['media:'],
    'object-src': ["'none'"],
    'script-src': ["'self'", ...inlineScripts, ...scriptHashes],
    // react-zoom-pan-pinch, the viewer's zoom, adds its stylesheet to the page as a `<style>`
    // element when it loads, and Vite's development server does the same for every stylesheet.
    'style-src': ["'self'", "'unsafe-inline'"],
  };
  return Object.entries(directives)
    .map(([directive, sources]) => [directive, ...sources].join(' '))
    .join('; ');
}

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>(?<body>[\s\S]*?)<\/script>/gu;
const POLICY_CONTENT = /(?<=<meta http-equiv="Content-Security-Policy" content=")[^"]*/u;

/** Returns the policy source that lets the browser run an inline script whose text is `body`. */
async function hashScript(body: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return `'sha256-${btoa(String.fromCodePoint(...new Uint8Array(digest)))}'`;
}

/**
 * Returns the built page `html` with its policy allowing the inline scripts the page holds, and
 * no others. React Router writes those scripts, which start the app, only as it builds the page,
 * so their hashes can't be known when the root route renders the policy.
 */
export async function allowInlineScripts(html: string) {
  if (!POLICY_CONTENT.test(html)) {
    throw new Error('The page has no Content Security Policy to add its scripts to.');
  }
  const bodies = [...html.matchAll(INLINE_SCRIPT)].map((match) => match.groups?.body ?? '');
  const scriptHashes = await Promise.all(bodies.map((body) => hashScript(body)));
  const policy = contentSecurityPolicy({ isDevelopment: false, scriptHashes });
  return html.replace(POLICY_CONTENT, policy);
}
