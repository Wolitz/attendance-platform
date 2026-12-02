import { qrPath } from '../../shared/qr.ts';

/** A QR code drawn as one SVG path: no HTML strings, so it works under Trusted Types. */
export function Qr({ text, size = 240, label }: { text: string; size?: number; label: string }) {
  const { d, size: n } = qrPath(text);
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** What the QR in the room says: the app's address with the code, so a phone camera opens the app too. */
export const codeLink = (code: string) => `${location.origin}/?sifra=${code}`;

/** Reads a workshop code out of a scanned text: either the link above or six bare digits. */
export function codeFromScan(text: string): string | null {
  const t = text.trim();
  if (/^\d{6}$/.test(t)) return t;
  try {
    const u = new URL(t);
    if (u.origin !== location.origin) return null;
    const k = u.searchParams.get('sifra');
    return k && /^\d{6}$/.test(k) ? k : null;
  } catch { return null; }
}
