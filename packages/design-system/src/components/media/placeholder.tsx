import { tv } from '#cn';

const placeholder = tv({
  base: 'bg-fill',
  variants: {
    shape: {
      /** A page of A- or B-series paper, as the reader shows pages. */
      page: 'aspect-page',
      /** A grid's square thumbnail. */
      square: 'aspect-square rounded-inner',
    },
  },
});

/**
 * A plain stand-in for a photo or page not read yet, holding its place in its shape. It stays
 * still rather than shimmering: it is usually up for a moment, and motion there draws the eye
 * to the tiles that have nothing to show.
 */
export function Placeholder({ shape }: { shape: 'page' | 'square' }) {
  return <div aria-hidden className={placeholder({ shape })} />;
}
