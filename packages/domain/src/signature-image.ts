/** Regla de negocio. La firma de una propuesta requiere un trazo visible.
 * Vigente desde 2026-12-26. Revisar 2027-03-26. */
export function hasVisibleSignatureStroke(pixels: Uint8Array): boolean {
  const firstAlpha = pixels[3];
  for (let i = 4; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (alpha !== firstAlpha || (alpha !== 0 &&
      (pixels[i] !== pixels[0] || pixels[i + 1] !== pixels[1] || pixels[i + 2] !== pixels[2]))) return true;
  }
  return false;
}
