import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, mkdir, mkdtemp, open, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const dataDir = resolve(process.env.DATA_DIR || join(root, 'data'));
const linksDir = join(dataDir, '.links');
const endpointsDir = join(dataDir, '.endpoints');
const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT ?? 9960);
const maxFileBytes = 10 * 1024 ** 3;
const maxTextBytes = 64 * 1024;
const maxEndpointNoteLength = 200;
const uuidPattern = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const numberPattern = '[1-9][0-9]{0,14}';
const endpointKeyPattern = '[a-f0-9]{64}';
const endpointKey = new RegExp(`^${endpointKeyPattern}$`);
const endpointId = new RegExp(`^(${endpointKeyPattern})-(${uuidPattern})$`);
const itemIdPattern = new RegExp(`^${uuidPattern}$`);
const linkNumberPattern = new RegExp(`^${numberPattern}$`);
const shortPathPattern = new RegExp(`^/(${numberPattern})(/d)?$`);
const downloadPattern = new RegExp(`^/d/(${uuidPattern})$`);
const textPagePattern = new RegExp(`^/text/(${uuidPattern})$`);
const textApiPattern = new RegExp(`^/api/text/(${numberPattern}|${uuidPattern})$`);
const imagePagePattern = new RegExp(`^/image/(${uuidPattern})$`);
const imageApiPattern = new RegExp(`^/api/image/(${uuidPattern})$`);
const videoPagePattern = new RegExp(`^/video/(${uuidPattern})$`);
const videoApiPattern = new RegExp(`^/api/video/(${uuidPattern})$`);
const deletePattern = new RegExp(`^/api/shares/(${uuidPattern}|${endpointKeyPattern}-${uuidPattern})$`);
const imageTypes = {
  '.apng': 'image/apng',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.ico': 'image/x-icon',
  '.jfif': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.webp': 'image/webp',
};
const videoTypes = {
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.ogv': 'video/ogg',
  '.webm': 'video/webm',
};
const passwordPattern = /^[0-9]{4}$/;
const accessKey = randomBytes(32);
const failedAttempts = new Map();
const attemptWindow = 5 * 60_000;
const accessLifetime = 180;
setInterval(() => {
  for (const [id, attempt] of failedAttempts) {
    if (attempt.until <= Date.now()) failedAttempts.delete(id);
  }
}, attemptWindow).unref();

const securePage = [join(root, 'public/secure.html'), 'text/html; charset=utf-8'];
const imagePage = [join(root, 'public/image.html'), 'text/html; charset=utf-8'];
const videoPage = [join(root, 'public/video.html'), 'text/html; charset=utf-8'];
const textPage = [join(root, 'public/text.html'), 'text/html; charset=utf-8'];
const assets = new Map([
  ['/', [join(root, 'public/index.html'), 'text/html; charset=utf-8']],
  ['/style.css', [join(root, 'public/style.css'), 'text/css; charset=utf-8']],
  ['/app.js', [join(root, 'public/app.js'), 'text/javascript; charset=utf-8']],
  ['/video.js', [join(root, 'public/video.js'), 'text/javascript; charset=utf-8']],
  ['/image.js', [join(root, 'public/image.js'), 'text/javascript; charset=utf-8']],
  ['/text.js', [join(root, 'public/text.js'), 'text/javascript; charset=utf-8']],
  ['/password.js', [join(root, 'public/password.js'), 'text/javascript; charset=utf-8']],
  ['/secure.js', [join(root, 'public/secure.js'), 'text/javascript; charset=utf-8']],
  ['/clipboard.js', [join(root, 'public/clipboard.js'), 'text/javascript; charset=utf-8']],
  ['/qrcode.js', [require.resolve('qrcode-generator'), 'text/javascript; charset=utf-8']],
]);
let nextLinkNumber = 1;

function canonicalPath(pathname) {
  return pathname.replace(/%([0-9a-f]{2})/gi, (encoded, hex) => {
    const character = String.fromCharCode(Number.parseInt(hex, 16));
    return /^[a-z0-9_.~-]$/i.test(character) ? character : encoded.toUpperCase();
  });
}

function endpointPath(value) {
  const path = value?.trim();
  if (!path || !path.startsWith('/') || path.startsWith('//') || /[\s\\?#\p{Cc}]/u.test(path) || /%(?![0-9a-f]{2})|%2f|%5c/i.test(path)) {
    throw new HttpError(400, '请输入接口路径，例如 /user/info。');
  }
  if (canonicalPath(path).split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new HttpError(400, '接口路径不能包含 . 或 .. 路径段。');
  }
  const normalized = canonicalPath(new URL(path, 'http://localhost').pathname);
  const systemRoutes = [shortPathPattern, downloadPattern, textPagePattern, textApiPattern, imagePagePattern, imageApiPattern, videoPagePattern, videoApiPattern, deletePattern];
  if (normalized === '/api/shares' || assets.has(normalized) || systemRoutes.some((pattern) => pattern.test(normalized))) {
    throw new HttpError(409, '该路径由 MyShare 使用，请换一个路径。');
  }
  return normalized;
}

function endpointKeyFor(pathname) {
  return createHash('sha256').update(pathname).digest('hex');
}

function configuredShareOrigin() {
  if (!process.env.SHARE_BASE_URL) return null;
  const url = new URL(process.env.SHARE_BASE_URL);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== `${url.origin}/`) {
    throw new Error('SHARE_BASE_URL 必须是 HTTP 或 HTTPS 地址，且只包含主机名和端口。');
  }
  return url.origin;
}

function lanAddress() {
  if (host !== '0.0.0.0' && host !== '::') {
    return /^(127\.|localhost$|::1$)/i.test(host) ? null : host.includes(':') ? `[${host}]` : host;
  }
  const interfaces = Object.entries(networkInterfaces());
  for (const [name, addresses] of interfaces) {
    if (/^(lo|utun|tun|tap|docker|veth|vmnet|virbr|tailscale)/i.test(name)) continue;
    const address = addresses.find(({ address, family, internal }) => (
      !internal && family === 'IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)
    ));
    if (address) return address.address;
  }
  return null;
}

function lanOrigin(port) {
  const address = lanAddress();
  return address ? `http://${address}:${port}` : null;
}

function serverIp(request, localOrigin) {
  const address = request.socket.localAddress?.replace(/^::ffff:(?=\d+\.)/i, '');
  if (address && address !== '::1' && !address.startsWith('127.')) return address;
  const lanIp = localOrigin ? new URL(localOrigin).hostname.replace(/^\[|\]$/g, '') : '';
  return isIP(lanIp) ? lanIp : address;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

function filenameFor(name, kind) {
  const sanitized = (name || '').replace(/[\p{Cc}<>:"/\\|?*]/gu, '_').trim().replace(/[. ]+$/u, '');
  const filename = Array.from(sanitized).slice(0, 180).join('');
  if (kind === 'file') return filename || '未命名文件';
  return filename.toLowerCase().endsWith('.txt') ? filename : `${filename || '分享文本'}.txt`;
}

function textPreview(content) {
  const characters = Array.from(content.trim().replace(/\s+/gu, ' '));
  return characters.length > 80 ? `${characters.slice(0, 80).join('')}…` : characters.join('');
}

async function readMetadata(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, '分享内容不存在。');
    throw error;
  }
}

async function readLinkNumbers() {
  const numbers = new Map();
  const names = await readdir(linksDir);
  for (const name of names) {
    if (!linkNumberPattern.test(name)) continue;
    const number = Number(name);
    const { id } = await readMetadata(join(linksDir, name));
    numbers.set(id, Math.min(numbers.get(id) ?? number, number));
    nextLinkNumber = Math.max(nextLinkNumber, number + 1);
  }
  return numbers;
}

async function assignLinkNumber(id, metadataPath) {
  while (true) {
    const number = nextLinkNumber++;
    const path = join(linksDir, String(number));
    try {
      // An atomic hard link reserves the number without copying or modifying the metadata.
      await link(metadataPath, path);
      return number;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await readMetadata(path);
      if (existing.id === id) return number;
    }
  }
}

async function itemDirectories() {
  const entries = await readdir(dataDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory() && itemIdPattern.test(entry.name)).map((entry) => entry.name);
}

async function assignLinksToExistingItems() {
  const ids = await itemDirectories();
  const numbers = await readLinkNumbers();
  const missing = [];
  for (const id of ids) {
    if (!numbers.has(id)) missing.push(await readItem(id));
  }
  missing.sort((first, second) => first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id));
  for (const item of missing) {
    await assignLinkNumber(item.id, join(dataDir, item.id, 'meta.json'));
  }
}

async function saveShare(request, url) {
  const kind = url.searchParams.get('kind');
  if (!['file', 'text', 'endpoint'].includes(kind) || request.headers['content-type'] !== 'application/octet-stream') {
    request.resume();
    throw new HttpError(400, '无法识别上传格式。');
  }

  const limit = kind === 'text' ? maxTextBytes : maxFileBytes;
  const tooLarge = new HttpError(413, kind === 'text' ? '文本不能超过 64 KB。' : '文件太大，无法上传。');
  if (Number(request.headers['content-length']) > limit) {
    request.resume();
    throw tooLarge;
  }

  let path;
  let note;
  try {
    if (kind === 'endpoint') {
      path = endpointPath(url.searchParams.get('path'));
      note = url.searchParams.get('note')?.trim() || undefined;
      if (note?.length > maxEndpointNoteLength) throw new HttpError(400, `备注不能超过 ${maxEndpointNoteLength} 个字符。`);
    }
  } catch (error) {
    request.resume();
    throw error;
  }
  const password = kind !== 'endpoint' && url.searchParams.get('secure') === '1'
    ? String(randomInt(10_000)).padStart(4, '0')
    : undefined;
  const uuid = randomUUID();
  const key = path ? endpointKeyFor(path) : null;
  const staging = await mkdtemp(join(dataDir, '.upload-'));
  const folder = key ? join(staging, uuid) : staging;
  let size = 0;

  try {
    if (key) await mkdir(folder);
    async function* limitedBody() {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > limit) {
          request.resume();
          throw tooLarge;
        }
        yield chunk;
      }
    }

    const payload = join(folder, 'payload');
    await pipeline(limitedBody(), createWriteStream(payload, { flags: 'wx' }));
    let preview;
    if (kind === 'text') {
      let content;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(payload));
      } catch (error) {
        if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
        throw new HttpError(400, '文本必须使用 UTF-8 编码。');
      }
      if (!content.trim()) throw new HttpError(400, '请输入要分享的文本。');
      if (!password) preview = textPreview(content);
    }

    const item = {
      id: key ? `${key}-${uuid}` : uuid,
      name: path || filenameFor(url.searchParams.get('name'), kind),
      kind,
      size,
      createdAt: new Date().toISOString(),
      preview,
      passwordHash: password === undefined ? undefined : hashPassword(uuid, password),
      path,
      note,
    };
    const metadataPath = join(folder, 'meta.json');
    await writeFile(metadataPath, JSON.stringify(item));
    if (key) {
      try {
        await rename(staging, join(endpointsDir, key));
      } catch (error) {
        if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw new HttpError(409, '该接口路径已存在。');
        throw error;
      }
      return item;
    }
    const number = await assignLinkNumber(item.id, metadataPath);
    await rename(folder, join(dataDir, item.id));
    return { ...publicItem({ ...item, path: `/${number}` }), password };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function readItem(id) {
  return readMetadata(join(dataDir, id, 'meta.json'));
}

async function readLinkedItem(number) {
  const { id } = await readMetadata(join(linksDir, number));
  return readItem(id);
}

async function readEndpoint(key) {
  const directory = join(endpointsDir, key);
  try {
    const uuid = (await readdir(directory)).find((name) => itemIdPattern.test(name));
    if (!uuid) return null;
    const folder = join(directory, uuid);
    return { item: await readMetadata(join(folder, 'meta.json')), payload: join(folder, 'payload') };
  } catch (error) {
    if (error.code === 'ENOENT' || error.status === 404) return null;
    throw error;
  }
}

async function readText(id) {
  try {
    return await readFile(join(dataDir, id, 'payload'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, '找不到这条文本分享。');
    throw error;
  }
}

async function deleteShare(id) {
  const endpoint = endpointId.exec(id);
  if (!endpoint) await readItem(id);
  const number = endpoint ? undefined : (await readLinkNumbers()).get(id);
  const directory = endpoint ? join(endpointsDir, endpoint[1]) : dataDir;
  const folderName = endpoint ? endpoint[2] : id;
  const folder = await mkdtemp(join(dataDir, '.delete-'));

  try {
    if (number !== undefined) {
      // Preserve the number without retaining the deleted item's filename or text preview.
      const reference = join(folder, 'reference.json');
      await writeFile(reference, JSON.stringify({ id }));
      await rename(reference, join(linksDir, String(number)));
    }
    await rename(join(directory, folderName), join(folder, 'item'));
    if (endpoint) {
      await rmdir(directory).catch((error) => {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) console.error(error);
      });
    }
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, '分享内容不存在。');
    throw error;
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 2 }).catch((error) => console.error(error));
  }
}

function imageType(item) {
  return item.kind === 'file' ? imageTypes[extname(item.name).toLowerCase()] : undefined;
}

function videoType(item) {
  return item.kind === 'file' ? videoTypes[extname(item.name).toLowerCase()] : undefined;
}

function publicItem(item) {
  const { passwordHash, ...visible } = item;
  if (!passwordHash) return visible;
  delete visible.path;
  return { ...visible, secure: true };
}

function hashPassword(id, password) {
  return createHash('sha256').update(id).update(password).digest('hex');
}

function accessToken(id, expires) {
  return createHmac('sha256', accessKey).update(`${id}:${expires}`).digest('hex');
}

function accessCookie(id) {
  return `myshare_access_${id}`;
}

function hasAccess(request, item) {
  const prefix = `${accessCookie(item.id)}=`;
  const value = request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(prefix))?.slice(prefix.length);
  const match = /^(\d+)\.([a-f0-9]{64})$/.exec(value ?? '');
  return Boolean(match && Number(match[1]) > Date.now()
    && timingSafeEqual(Buffer.from(match[2]), Buffer.from(accessToken(item.id, match[1]))));
}

function requireAccess(request, item) {
  if (item.passwordHash && !hasAccess(request, item)) throw new HttpError(401, '需要验证安全密码。');
}

function verifyPassword(request, response, item) {
  if (hasAccess(request, item)) return;

  const password = request.headers['x-share-password'];
  if (password === undefined) throw new HttpError(401, '需要验证安全密码。');
  if (typeof password !== 'string' || !passwordPattern.test(password)) {
    throw new HttpError(400, '安全密码格式无效。');
  }
  const now = Date.now();
  let attempt = failedAttempts.get(item.id);
  if (!attempt || attempt.until <= now) attempt = { count: 0, until: now + attemptWindow };
  if (attempt.count >= 5) {
    response.setHeader('Retry-After', Math.ceil((attempt.until - now) / 1000));
    throw new HttpError(429, '尝试次数过多，请稍后重试。');
  }
  if (!timingSafeEqual(Buffer.from(hashPassword(item.id, password)), Buffer.from(item.passwordHash))) {
    attempt.count += 1;
    failedAttempts.set(item.id, attempt);
    throw new HttpError(403, '安全密码错误，请重试。');
  }
  failedAttempts.delete(item.id);

  const expires = now + accessLifetime * 1000;
  const value = `${expires}.${accessToken(item.id, expires)}`;
  const secure = request.headers.origin?.startsWith('https://') || request.socket.encrypted ? '; Secure' : '';
  response.setHeader('Set-Cookie', `${accessCookie(item.id)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${accessLifetime}${secure}`);
}

async function unlockShare(request, response, item, url) {
  request.resume();
  const action = url.searchParams.get('action');
  if (!item.passwordHash || !['open', 'preview', 'download', 'link', 'copy-text'].includes(action)) {
    throw new HttpError(400, '无法验证这条分享。');
  }
  if (action === 'copy-text' && item.kind !== 'text') throw new HttpError(404, '找不到这条文本分享。');
  verifyPassword(request, response, item);

  if (action === 'copy-text') {
    sendJson(response, 200, { content: await readText(item.id), path: `/text/${item.id}` });
    return;
  }
  if (action === 'link') {
    const number = (await readLinkNumbers()).get(item.id);
    if (!number) throw new HttpError(404, '分享链接不存在。');
    sendJson(response, 200, { path: `/${number}` });
    return;
  }

  const previewKind = item.kind === 'text' ? 'text' : imageType(item) ? 'image' : videoType(item) ? 'video' : null;
  const previewPath = previewKind && `/${previewKind}/${item.id}`;
  const preview = action === 'preview' || (action === 'open' && previewPath);
  if (preview && !previewPath) throw new HttpError(400, '此文件需要下载后查看。');
  sendJson(response, 200, { path: preview ? previewPath : `/d/${item.id}` });
}

async function listItems() {
  const ids = await itemDirectories();
  const numbers = await readLinkNumbers();
  const items = [];
  for (const id of ids) {
    try {
      const item = await readItem(id);
      if (item.kind === 'text' && !item.passwordHash && item.preview === undefined) item.preview = textPreview(await readText(id));
      if (numbers.has(id)) item.path = `/${numbers.get(id)}`;
      if (imageType(item)) item.imageUrl = `/api/image/${id}`;
      const type = videoType(item);
      if (type) item.videoType = type;
      items.push(publicItem(item));
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  for (const key of await readdir(endpointsDir)) {
    if (!endpointKey.test(key)) continue;
    const endpoint = await readEndpoint(key);
    if (endpoint) items.push(endpoint.item);
  }
  return items.sort((first, second) => second.createdAt.localeCompare(first.createdAt));
}

function download(request, response, item) {
  requireAccess(request, item);
  const encodedName = encodeURIComponent(item.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return sendPayload(request, response, join(dataDir, item.id, 'payload'), item.size, {
    'Content-Type': item.kind === 'text' ? 'text/plain; charset=utf-8' : 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${item.kind === 'text' ? 'share.txt' : 'download'}"; filename*=UTF-8''${encodedName}`,
  });
}

function videoRange(request, size) {
  if (request.method !== 'GET' || request.headers['if-range']) return null;
  // Unsupported range units and multipart requests receive the full representation.
  const match = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.range ?? '');
  if (!match || (!match[1] && !match[2])) return null;

  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : false;
}

async function sendVideo(request, response, item, type) {
  const range = videoRange(request, item.size);
  response.setHeader('Accept-Ranges', 'bytes');
  if (range === false) {
    response.setHeader('Content-Range', `bytes */${item.size}`);
    throw new HttpError(416, '请求的视频范围超出文件大小。');
  }
  const headers = {
    'Content-Type': type,
    'X-Share-Filename': encodeURIComponent(item.name),
    'X-Share-Protected': String(Boolean(item.passwordHash)),
  };
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${item.size}`;
  await sendPayload(request, response, join(dataDir, item.id, 'payload'), item.size, headers, range);
}

async function sendPayload(request, response, path, size, headers, range = null) {
  const payloadHeaders = { ...headers, 'Content-Length': range ? range.end - range.start + 1 : size };
  if (request.method === 'HEAD') {
    response.writeHead(200, payloadHeaders);
    response.end();
    return;
  }

  let file;
  try {
    file = await open(path, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, '分享内容不存在。');
    throw error;
  }
  let stream;
  try {
    if (response.destroyed) return;
    response.writeHead(range ? 206 : 200, payloadHeaders);
    stream = file.createReadStream(range ?? undefined);
    await pipeline(stream, response);
  } finally {
    stream?.destroy();
    await file.close();
  }
}

async function sendAsset(request, response, [path, type]) {
  const body = await readFile(path);
  response.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length });
  response.end(request.method === 'GET' ? body : undefined);
}

const shareOrigin = configuredShareOrigin();
await Promise.all([linksDir, endpointsDir].map((directory) => mkdir(directory, { recursive: true })));
await assignLinksToExistingItems();

const server = createServer({ requestTimeout: 0, headersTimeout: 60_000 }, async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");

  try {
    const url = new URL(request.url, 'http://localhost');
    if (request.method === 'POST' && url.pathname === '/api/shares') {
      sendJson(response, 201, await saveShare(request, url));
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/shares') {
      const localOrigin = lanOrigin(server.address().port);
      sendJson(response, 200, {
        serverIp: serverIp(request, localOrigin),
        items: await listItems(),
        maxFileBytes,
        shareOrigin,
        lanOrigin: localOrigin,
      });
      return;
    }

    const deleteMatch = deletePattern.exec(url.pathname);
    if (request.method === 'POST') {
      const short = shortPathPattern.exec(url.pathname);
      if (short && !short[2]) {
        await unlockShare(request, response, await readLinkedItem(short[1]), url);
        return;
      }
      if (deleteMatch && itemIdPattern.test(deleteMatch[1])) {
        await unlockShare(request, response, await readItem(deleteMatch[1]), url);
        return;
      }
    }

    if (request.method === 'DELETE' && deleteMatch) {
      request.resume();
      await deleteShare(deleteMatch[1]);
      response.writeHead(204);
      response.end();
      return;
    }

    const textMatch = textApiPattern.exec(url.pathname);
    if (request.method === 'GET' && textMatch) {
      const key = textMatch[1];
      const short = linkNumberPattern.test(key);
      const item = short ? await readLinkedItem(key) : await readItem(key);
      if (item.kind !== 'text') throw new HttpError(404, '找不到这条文本分享。');
      requireAccess(request, item);
      sendJson(response, 200, {
        secure: Boolean(item.passwordHash),
        content: await readText(item.id),
        downloadPath: short ? `/${key}/d` : `/d/${key}`,
      });
      return;
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const videoPreview = videoPagePattern.exec(url.pathname);
      if (videoPreview) {
        const item = await readItem(videoPreview[1]);
        if (!videoType(item)) throw new HttpError(404, '找不到可预览的视频。');
        await sendAsset(request, response, videoPage);
        return;
      }
      const videoMatch = videoApiPattern.exec(url.pathname);
      if (videoMatch) {
        const item = await readItem(videoMatch[1]);
        const type = videoType(item);
        if (!type) throw new HttpError(404, '找不到可预览的视频。');
        requireAccess(request, item);
        response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'none'");
        await sendVideo(request, response, item, type);
        return;
      }
      const imagePreview = imagePagePattern.exec(url.pathname);
      if (imagePreview) {
        const item = await readItem(imagePreview[1]);
        if (!imageType(item)) throw new HttpError(404, '找不到这张图片。');
        await sendAsset(request, response, imagePage);
        return;
      }
      const imageMatch = imageApiPattern.exec(url.pathname);
      if (imageMatch) {
        const item = await readItem(imageMatch[1]);
        const type = imageType(item);
        if (!type) throw new HttpError(404, '找不到这张图片。');
        requireAccess(request, item);
        // A direct visit must not give an uploaded SVG access to the application origin.
        response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'none'");
        await sendPayload(request, response, join(dataDir, item.id, 'payload'), item.size, {
          'Content-Type': type,
          'X-Share-Filename': encodeURIComponent(item.name),
          'X-Share-Protected': String(Boolean(item.passwordHash)),
        });
        return;
      }
      const shortMatch = shortPathPattern.exec(url.pathname);
      if (shortMatch) {
        const item = await readLinkedItem(shortMatch[1]);
        if (item.passwordHash && !shortMatch[2]) await sendAsset(request, response, securePage);
        else if (item.kind === 'text' && !shortMatch[2]) await sendAsset(request, response, textPage);
        else await download(request, response, item);
        return;
      }
      const match = downloadPattern.exec(url.pathname);
      if (match) {
        await download(request, response, await readItem(match[1]));
        return;
      }
      const oldText = textPagePattern.exec(url.pathname);
      if (oldText) {
        const item = await readItem(oldText[1]);
        if (item.kind !== 'text') throw new HttpError(404, '找不到这条文本分享。');
        await sendAsset(request, response, textPage);
        return;
      }
      const asset = assets.get(url.pathname);
      if (asset) {
        await sendAsset(request, response, asset);
        return;
      }
    }

    request.resume();
    const endpoint = await readEndpoint(endpointKeyFor(canonicalPath(url.pathname)));
    if (endpoint) {
      if (request.method !== 'GET' && request.method !== 'POST') {
        response.setHeader('Allow', 'GET, POST');
        throw new HttpError(405, '该接口支持 GET 和 POST。');
      }
      await sendPayload(request, response, endpoint.payload, endpoint.item.size, { 'Content-Type': 'application/json; charset=utf-8' });
      return;
    }
    throw new HttpError(404, '页面不存在。');
  } catch (error) {
    if (!(error instanceof HttpError) && !['ABORT_ERR', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) {
      console.error(error);
    }
    if (!response.headersSent && !response.destroyed) {
      sendJson(response, error.status || 500, { error: error.status ? error.message : '服务器暂时无法处理请求。' });
    }
  }
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用，请设置 PORT 后重试。` : error.message);
  process.exitCode = 1;
});

function stopServer(signal) {
  console.log(`MyShare 正在停止（${signal}）。`);
  server.close();
  server.closeAllConnections();
}

process.once('SIGINT', stopServer);
process.once('SIGTERM', stopServer);

server.listen(port, host, () => {
  const address = server.address();
  const localHost = address.address === '0.0.0.0' ? '127.0.0.1' : address.address === '::' ? '::1' : address.address;
  const localOrigin = `http://${localHost.includes(':') ? `[${localHost}]` : localHost}:${address.port}`;
  console.log(`本机访问 ${localOrigin}`);
  const sharedOrigin = shareOrigin || lanOrigin(address.port);
  if (sharedOrigin && sharedOrigin !== localOrigin) console.log(`分享地址 ${sharedOrigin}`);
});
