const sessions = new Map();
const sessionPrefix = 'myshare-upload:';
const maxRetries = 3;

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class UploadPausedError extends Error {}

export async function requestJson(path, options) {
  const response = await fetch(path, options);
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new RequestError(result?.error || '请求失败，请重试。', response.status);
  return result;
}

async function fileKey(file) {
  // Sample the file as well as checking its metadata so selecting a similarly named file cannot ordinarily resume another upload.
  const sampleSize = 8192;
  const end = Math.max(0, file.size - sampleSize);
  const points = new Set([0, Math.floor(end / 2), end]);
  let hash = 0xcbf29ce484222325n;
  for (const start of points) {
    const bytes = new Uint8Array(await file.slice(start, start + sampleSize).arrayBuffer());
    for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return sessionPrefix + JSON.stringify([file.name, file.size, file.lastModified, hash.toString(16)]);
}

function savedSession(key) {
  if (sessions.has(key)) return sessions.get(key);
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function rememberSession(key, id) {
  sessions.set(key, id);
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch {
    // Uploads can still resume within the current page when storage is unavailable.
  }
}

function sendChunk(path, offset, chunk, reportProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PATCH', path);
    request.responseType = 'json';
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.setRequestHeader('Upload-Offset', String(offset));
    let timer;
    const resetTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => request.abort(), 60_000);
    };
    request.upload.addEventListener('progress', ({ loaded }) => {
      resetTimeout();
      reportProgress(offset + loaded);
    });
    request.addEventListener('loadend', () => clearTimeout(timer));
    request.addEventListener('load', () => {
      if (request.status === 200) resolve(request.response);
      else reject(new RequestError(request.response?.error || '分片上传失败。', request.status));
    });
    const interrupted = () => reject(new RequestError('网络连接中断。', 0));
    request.addEventListener('error', interrupted);
    request.addEventListener('abort', interrupted);
    resetTimeout();
    request.send(chunk);
  });
}

export async function uploadFile(file, { password, ttl, chunkBytes, onProgress }) {
  const key = await fileKey(file);
  let id = savedSession(key);
  let offset;
  let retries = 0;
  const headers = { 'Content-Type': 'application/json' };
  const options = new URLSearchParams({ ttl });
  if (password) {
    options.set('secure', '1');
    headers['X-Share-Password'] = password;
  }

  for (;;) {
    try {
      if (!id) {
        const params = new URLSearchParams({ name: file.name, size: String(file.size) });
        const session = await requestJson(`/api/uploads?${params}`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        ({ id, offset } = session);
        rememberSession(key, id);
      }
      const path = `/api/uploads/${id}`;
      if (offset === undefined) ({ offset } = await requestJson(path));
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size) throw new Error('服务器返回了无效的上传位置。');
      onProgress(file.size ? offset / file.size : 1);
      if (offset < file.size) {
        const end = Math.min(offset + chunkBytes, file.size);
        const chunk = file.slice(offset, end);
        const result = await sendChunk(path, offset, chunk, (loaded) => onProgress(loaded / file.size));
        if (result?.offset !== end) throw new Error('上传位置与分片大小不一致。');
        offset = end;
        retries = 0;
        continue;
      }
      const result = await requestJson(`${path}/complete?${options}`, { method: 'POST', headers });
      rememberSession(key, null);
      return result;
    } catch (error) {
      if (error.status === 404 && id) {
        rememberSession(key, null);
        id = null;
      } else if (!(error instanceof TypeError || [0, 409, 429].includes(error.status) || error.status >= 500)) {
        throw error;
      }
      offset = undefined;
      if (++retries > maxRetries) throw new UploadPausedError('上传已暂停，网络恢复后可以继续。');
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (retries - 1)));
    }
  }
}
