const TOKEN_STORAGE_KEY = 'labsecure_remote_token';

let apiBase = '';
let authToken = '';
let unauthorizedHandler = () => {};

try {
  authToken = sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
} catch {
  authToken = '';
}

export function setApiBase(baseUrl) {
  apiBase = String(baseUrl || '').trim().replace(/\/+$/g, '');
}

export function getApiBase() {
  return apiBase;
}

export function setAuthToken(token) {
  authToken = String(token || '').trim();
  try {
    if (authToken) sessionStorage.setItem(TOKEN_STORAGE_KEY, authToken);
    else sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

export function clearAuthToken() {
  setAuthToken('');
}

export function getAuthToken() {
  return authToken;
}

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = typeof fn === 'function' ? fn : () => {};
}

export function apiUrl(path) {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${apiBase}${cleanPath}`;
}

export function authMediaUrl(path) {
  const full = apiUrl(path);
  if (!authToken) return full;
  const sep = full.includes('?') ? '&' : '?';
  return `${full}${sep}token=${encodeURIComponent(authToken)}`;
}

export async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (authToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  let body = options.body;
  if (body && typeof body === 'object' && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    body = JSON.stringify(body);
  }

  const res = await fetch(apiUrl(path), {
    ...options,
    headers,
    body,
  });

  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    clearAuthToken();
    unauthorizedHandler();
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : null;

  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }

  return data;
}

export class SseClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.source = null;
  }

  connect() {
    this.disconnect();
    if (!apiBase) return;
    const es = new EventSource(authMediaUrl('/api/events'));
    this.source = es;

    const events = ['init', 'status', 'capture', 'capture_deleted', 'settings', 'viewers'];
    for (const evt of events) {
      es.addEventListener(evt, (e) => {
        try {
          const data = JSON.parse(e.data);
          this.handlers[evt]?.(data);
        } catch {
          // Ignore malformed SSE frame
        }
      });
    }

    es.onerror = () => {
      this.handlers.connectionError?.();
    };
  }

  disconnect() {
    if (this.source) {
      this.source.close();
      this.source = null;
    }
  }
}
