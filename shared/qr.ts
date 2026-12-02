import qrcode from 'qrcode-generator';

/** A QR code as one SVG path (with a 2-module quiet zone), for the phone app and for server-rendered pages. */
export function qrPath(text: string): { d: string; size: number } {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount(), m = 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (q.isDark(r, col)) d += `M${col + m} ${r + m}h1v1h-1z`;
  return { d, size: n + 2 * m };
}
