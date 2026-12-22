/**
 * Χριστουγεννιάτικη γιρλάντα έλατου γύρω από τη σκακιέρα.
 * Προ-ψημένη διαφανής εικόνα WebP (`frame-evergreen.webp`, μαζί με την απαλή σκιά της) ώστε κάθε σκακιέρα
 * να μοιράζεται μία στατική GPU υφή αντί για 200+ live SVG κόμβους και CSS `filter: drop-shadow`.
 */
import { memo } from 'react';

export const EvergreenFrame = memo(function EvergreenFrame() {
  return (
    <img
      className="evergreen-garland"
      src="/themes/board/frame-evergreen.webp"
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
    />
  );
});
