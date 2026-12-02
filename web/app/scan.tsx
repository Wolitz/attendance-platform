import { useEffect, useRef, useState } from 'react';
import { tr } from '../ui/i18n.ts';
import { Icon, Sheet } from '../ui/kit.tsx';
import { codeFromScan } from '../ui/qr.tsx';

type Detector = { detect: (s: CanvasImageSource) => Promise<{ rawValue: string }[]> };

/** Camera view that reads the workshop QR. Reading happens on the phone, so it works without internet too. */
export function Scanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const done = useRef(onCode);
  done.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null, stop = false, timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement('canvas');
    const g = canvas.getContext('2d', { willReadFrequently: true })!;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error(tr('This browser cannot use the camera. Type the code instead.'));
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (stop) return;
      const v = video.current!;
      v.srcObject = stream;
      await v.play();
      // The built-in reader is faster where it exists (Android); elsewhere a small library reads the picture.
      const native: Detector | null = 'BarcodeDetector' in window ? new (window as any).BarcodeDetector({ formats: ['qr_code'] }) : null;
      const jsQR = native ? null : (await import('jsqr')).default;
      const tick = async () => {
        if (stop) return;
        let text: string | null = null;
        if (v.videoWidth) {
          if (native) text = (await native.detect(v).catch(() => []))[0]?.rawValue ?? null;
          else {
            const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
            canvas.width = Math.round(v.videoWidth * scale); canvas.height = Math.round(v.videoHeight * scale);
            g.drawImage(v, 0, 0, canvas.width, canvas.height);
            text = jsQR!(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
          }
        }
        const code = text ? codeFromScan(text) : null;
        if (code) { navigator.vibrate?.(60); done.current(code); return; }
        if (text) setError(tr('This is not a session QR code.'));
        timer = setTimeout(() => void tick(), 180);
      };
      void tick();
    })().catch((e) => setError(e?.name === 'NotAllowedError' ? tr('The camera is not allowed. Allow it in settings or type the code.') : e instanceof Error && e.message ? e.message : tr('The camera is not available. Type the code.')));
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  return (
    <Sheet title={tr('Scan QR code')} onClose={onClose}>
      <div className="stack lg">
        <div className="scan"><video ref={video} playsInline muted /><i aria-hidden="true" /></div>
        {error ? <div className="note bad" role="alert"><Icon name="warn" size={20} /><span>{error}</span></div> : <p className="center muted">{tr('Point the camera at the QR code the organizer shows in the room.')}</p>}
        <button className="btn big ghost" onClick={onClose}>{tr('Type the code instead')}</button>
      </div>
    </Sheet>
  );
}
