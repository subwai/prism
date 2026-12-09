/**
 * A plain stand-in for a page not read yet, holding its place in the page's shape. It stays
 * still rather than shimmering: it is usually up for a moment, and motion there draws the eye
 * to the pages that have nothing to show.
 */
export function Placeholder() {
  return <div aria-hidden className="aspect-page bg-fill" />;
}
