/** Stylesheets, which Vite adds to the page. */
declare module '*.css';

/** Images imported as URLs, which Vite serves and bundles. */
declare module '*.svg' {
  const url: string;
  export default url;
}

/** Files imported with `?url`, which Vite serves and bundles. */
declare module '*?url' {
  const url: string;
  export default url;
}
