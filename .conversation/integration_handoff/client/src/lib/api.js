// Every request goes to /api on the same origin. The session lives in an httpOnly cookie, so
// no token is ever stored in JavaScript. The custom header is part of the CSRF protection.

export class ApiError extends Error {
  constructor(status, code, message, details, fields) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.fields = fields;
  }
}

let unauthorizedHandler = null;
export const setUnauthorizedHandler = (fn) => {
  unauthorizedHandler = fn;
};

const HEADERS = { 'X-Requested-With': 'pdfgenius' };

function toError(status, data) {
  const e = data?.error || {};
  return new ApiError(status, e.code || 'ERROR', e.message || 'Something went wrong. Please try again.', e.details, e.fields);
}

function handleFailure(path, err) {
  // A 401 on a normal call means the session ended. Failed sign-in attempts also return 401 and are handled by the form.
  if (err.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/register')) unauthorizedHandler?.();
  throw err;
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = { ...HEADERS };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      signal,
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again.');
  }
  let data = null;
  if ((res.headers.get('content-type') || '').includes('application/json')) data = await res.json().catch(() => null);
  if (!res.ok || data?.ok === false) return handleFailure(path, toError(res.status, data));
  return data;
}

export const get = (path, opts) => api(path, opts);
export const post = (path, body, opts) => api(path, { method: 'POST', body: body ?? {}, ...opts });
export const patch = (path, body, opts) => api(path, { method: 'PATCH', body, ...opts });
export const put = (path, body, opts) => api(path, { method: 'PUT', body, ...opts });
export const del = (path, body, opts) => api(path, { method: 'DELETE', body, ...opts });

// Multipart upload with progress (fetch cannot report upload progress, XHR can).
export function upload(path, formData, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api' + path);
    for (const [k, v] of Object.entries(HEADERS)) xhr.setRequestHeader(k, v);
    xhr.withCredentials = true;
    xhr.responseType = 'json';

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.({ phase: 'upload', percent: Math.round((e.loaded / e.total) * 100) });
    };
    xhr.upload.onload = () => onProgress?.({ phase: 'processing', percent: 100 });
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again.'));
    xhr.ontimeout = () => reject(new ApiError(0, 'TIMEOUT', 'The upload timed out. Please try again.'));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    xhr.onload = () => {
      const data = xhr.response;
      if (xhr.status >= 200 && xhr.status < 300 && data?.ok !== false) return resolve(data);
      try {
        handleFailure(path, toError(xhr.status, data));
      } catch (err) {
        reject(err);
      }
    };
    if (signal) signal.addEventListener('abort', () => xhr.abort());
    xhr.send(formData);
  });
}
