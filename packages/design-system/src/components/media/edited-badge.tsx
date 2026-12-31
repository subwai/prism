import { SlidersHorizontal } from 'lucide-react';

/**
 * Marks a photo that has edits, in the corner of its picture across from its rating: the same
 * white on a blurred pill as `RatingBadge`, and an icon rather than a word, as the smallest tiles
 * have no room for both.
 */
export function EditedBadge() {
  return (
    <span
      role="img"
      aria-label="Edited"
      className="text-on-media bg-scrim/50 pointer-events-none absolute top-1.5 right-1.5 z-1 flex items-center rounded-full p-0.75 backdrop-blur-sm"
    >
      <SlidersHorizontal size={9} strokeWidth={2} aria-hidden />
    </span>
  );
}
