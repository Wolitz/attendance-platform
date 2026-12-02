import { tr } from './i18n.ts';
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, message: string, code: string) { super(message); this.status = status; this.code = code; }
}
/** status 0 means the server could not be reached. */
export const isOffline = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504);

export async function api<T = any>(method: string, url: string, body?: unknown, opts: { timeout?: number } = {}): Promise<T> {
  let res: Response;
  try {
    const form = body instanceof FormData;
    res = await fetch(url, {
      method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(opts.timeout ?? 15_000),
      headers: { 'x-app': '1', 'x-locale': tr.locale, ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
  } catch { throw new ApiError(0, tr('No internet connection. Try again when the signal is back.'), 'offline'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? tr('Server error. Please try again.'), data?.code ?? 'error');
  return data as T;
}
export const get = <T = any>(url: string) => api<T>('GET', url);
export const post = <T = any>(url: string, body: unknown = {}) => api<T>('POST', url, body);
export const patch = <T = any>(url: string, body: unknown) => api<T>('PATCH', url, body);
export const put = <T = any>(url: string, body: unknown) => api<T>('PUT', url, body);
