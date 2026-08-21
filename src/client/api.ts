import type { ApiError } from '../shared/types';

let csrfToken = '';

export class ApiRequestError extends Error {
  constructor(public code: string, message: string, public status: number, public details?: unknown) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export function setCsrfToken(value: string) {
  csrfToken = value;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (csrfToken && !['GET', 'HEAD'].includes((init.method || 'GET').toUpperCase())) headers.set('X-CSRF-Token', csrfToken);
  const response = await fetch(path, { ...init, headers, credentials: 'include' });
  if (!response.ok) {
    const payload: ApiError = await response.json().then((value) => value as ApiError).catch(() => ({ error: { code: 'REQUEST_FAILED', message: '请求失败' } }));
    throw new ApiRequestError(payload.error.code, payload.error.message, response.status, payload.error.details);
  }
  if (response.status === 204) return undefined as T;
  return response.json().then((value) => value as T);
}

export function jsonBody(value: unknown): Pick<RequestInit, 'body'> {
  return { body: JSON.stringify(value) };
}

export function download(path: string, fileName?: string) {
  return fetch(path, { credentials: 'include', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} }).then(async (response) => {
    if (!response.ok) {
      const payload = await response.json() as ApiError;
      throw new ApiRequestError(payload.error.code, payload.error.message, response.status);
    }
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = fileName || response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''(.+)$/u)?.[1] || 'download';
    anchor.click();
    URL.revokeObjectURL(href);
  });
}
