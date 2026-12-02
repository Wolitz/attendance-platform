// Colour checks for white-label colours: white text has to stay readable on the organization's colour.
export const isHex = (s: string) => /^#[0-9a-f]{6}$/i.test(s);
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio between the colour and white. */
export const contrastWithWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);
/** AA for normal text. */
export const readableWithWhite = (hex: string) => isHex(hex) && contrastWithWhite(hex) >= 4.5;
export const DEFAULT_ACCENT = '#5a2160';
