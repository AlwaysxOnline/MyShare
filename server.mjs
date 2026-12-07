import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdir, mkdtemp, open, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import yazl from 'yazl';
import { filePreviewKind, FilePreviewError, readFilePreview } from './lib/file-preview.mjs';
import { linkedFileFormat, LinkPreviewError, localImageDimensions, remoteLinkImage, remoteLinkPreview } from './lib/link-preview.mjs';
import { findTextLinks } from './public/text-links.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const dataDir = resolve(process.env.DATA_DIR || join(root, 'data'));
const linksDir = join(dataDir, '.links');
const endpointsDir = join(dataDir, '.endpoints');
const uploadsDir = join(dataDir, '.uploads');
const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT ?? 9960);
const maxFileBytes = 10 * 1024 ** 3;
const maxTextBytes = 64 * 1024;
const maxEndpointNoteLength = 200;
const endpointEditHeaderBytes = 2048;
const uploadChunkBytes = 16 * 1024 ** 2;
const uploadRetention = 7 * 24 * 60 * 60_000;
const maxTagLength = 40;
const maxTagBodyBytes = 1024;
const defaultSharePageSize = 40;
const maxSharePageSize = 100;
const expiryOptions = new Set(['30', '60', '300', '600', '1800', '3600', '18000', '28800', '43200', '86400']);
const uuidPattern = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const numberPattern = '[1-9][0-9]{0,14}';
const endpointKeyPattern = '[a-f0-9]{64}';
const endpointKey = new RegExp(`^${endpointKeyPattern}$`);
const endpointId = new RegExp(`^(${endpointKeyPattern})-(${uuidPattern})$`);
const itemIdPattern = new RegExp(`^${uuidPattern}$`);
const linkNumberPattern = new RegExp(`^${numberPattern}$`);
const shortPathPattern = new RegExp(`^/(${numberPattern})(/d)?$`);
const downloadPattern = new RegExp(`^/d/(${uuidPattern})$`);
const filePagePattern = new RegExp(`^/file/(${uuidPattern})$`);
const fileApiPattern = new RegExp(`^/api/file/(${uuidPattern})(/md5|/preview)?$`);
const textPagePattern = new RegExp(`^/text/(${uuidPattern})$`);
const textApiPattern = new RegExp(`^/api/text/(${numberPattern}|${uuidPattern})(/link-preview|/link-image)?$`);
const imagePagePattern = new RegExp(`^/image/(${uuidPattern})$`);
const imageApiPattern = new RegExp(`^/api/image/(${uuidPattern})$`);
const videoPagePattern = new RegExp(`^/video/(${uuidPattern})$`);
const videoApiPattern = new RegExp(`^/api/video/(${uuidPattern})$`);
const deletePattern = new RegExp(`^/api/shares/(${uuidPattern}|${endpointKeyPattern}-${uuidPattern})$`);
const tagsPattern = new RegExp(`^/api/shares/(${numberPattern}|${uuidPattern})/tags$`);
const bundlePattern = new RegExp(`^/api/bundles/(${numberPattern})$`);
const uploadPattern = new RegExp(`^/api/uploads/(${uuidPattern})(/complete)?$`);
const tagFilenamePattern = /^tag-((?:[0-9a-f]{2})+)$/;
const activeUploads = new Set();
const pendingFileDigests = new Map();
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
const filePage = [join(root, 'public/file.html'), 'text/html; charset=utf-8'];
const imagePage = [join(root, 'public/image.html'), 'text/html; charset=utf-8'];
const videoPage = [join(root, 'public/video.html'), 'text/html; charset=utf-8'];
const textPage = [join(root, 'public/text.html'), 'text/html; charset=utf-8'];
const bundlePage = [join(root, 'public/bundle.html'), 'text/html; charset=utf-8'];
const expiredPage = [join(root, 'public/expired.html'), 'text/html; charset=utf-8'];
const assets = new Map([
  ['/', [join(root, 'public/index.html'), 'text/html; charset=utf-8']],
  ['/myshare-logo.png', [join(root, 'public/myshare-logo.png'), 'image/png']],
  ['/style.css', [join(root, 'public/style.css'), 'text/css; charset=utf-8']],
  ['/app.js', [join(root, 'public/app.js'), 'text/javascript; charset=utf-8']],
  ['/file.js', [join(root, 'public/file.js'), 'text/javascript; charset=utf-8']],
  ['/file-formats.js', [join(root, 'public/file-formats.js'), 'text/javascript; charset=utf-8']],
  ['/file-metadata.js', [join(root, 'public/file-metadata.js'), 'text/javascript; charset=utf-8']],
  ['/video.js', [join(root, 'public/video.js'), 'text/javascript; charset=utf-8']],
  ['/image.js', [join(root, 'public/image.js'), 'text/javascript; charset=utf-8']],
  ['/text.js', [join(root, 'public/text.js'), 'text/javascript; charset=utf-8']],
  ['/text-links.js', [join(root, 'public/text-links.js'), 'text/javascript; charset=utf-8']],
  ['/text-link-cards.js', [join(root, 'public/text-link-cards.js'), 'text/javascript; charset=utf-8']],
  ['/bundle.js', [join(root, 'public/bundle.js'), 'text/javascript; charset=utf-8']],
  ['/upload.js', [join(root, 'public/upload.js'), 'text/javascript; charset=utf-8']],
  ['/share-tags.js', [join(root, 'public/share-tags.js'), 'text/javascript; charset=utf-8']],
  ['/share-delete.js', [join(root, 'public/share-delete.js'), 'text/javascript; charset=utf-8']],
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
  const systemRoutes = [shortPathPattern, downloadPattern, filePagePattern, fileApiPattern, textPagePattern, textApiPattern, imagePagePattern, imageApiPattern, videoPagePattern, videoApiPattern, deletePattern, tagsPattern, bundlePattern, uploadPattern];
  if (['/api/shares', '/api/uploads', '/api/bundles'].includes(normalized) || assets.has(normalized) || systemRoutes.some((pattern) => pattern.test(normalized))) {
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

function expirySeconds(url) {
  const value = url.searchParams.get('ttl');
  if (value === null) return 86400;
  if (value === '') return 0;
  if (!expiryOptions.has(value)) throw new HttpError(400, '请选择有效的分享期限。');
  return Number(value);
}

function shareTiming(seconds) {
  const now = Date.now();
  return {
    createdAt: new Date(now).toISOString(),
    expiresAt: seconds ? new Date(now + seconds * 1000).toISOString() : undefined,
  };
}

function requireActive(item) {
  if (item.expiresAt && Date.parse(item.expiresAt) <= Date.now()) throw new HttpError(410, '分享已过期。');
}

function endpointNote(value) {
  const note = value?.trim() || undefined;
  if (note?.length > maxEndpointNoteLength) throw new HttpError(400, `备注不能超过 ${maxEndpointNoteLength} 个字符。`);
  return note;
}

function uploadPassword(request, url) {
  if (url.searchParams.get('secure') !== '1') return undefined;
  const password = request.headers['x-share-password'] ?? String(randomInt(10_000)).padStart(4, '0');
  if (typeof password !== 'string' || !passwordPattern.test(password)) {
    throw new HttpError(400, '安全分享密码必须为四位数字。');
  }
  return password;
}

function filenameFor(name, kind) {
  const sanitized = (name || '').replace(/[\p{Cc}\p{Cs}<>:"/\\|?*]/gu, '_').trim().replace(/[. ]+$/u, '');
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

async function publishShare(folder, item, number) {
  const metadataPath = join(folder, 'meta.json');
  await writeFile(join(folder, 'meta.new'), JSON.stringify(item));
  await rename(join(folder, 'meta.new'), metadataPath);
  number ??= await assignLinkNumber(item.id, metadataPath);
  await rename(folder, join(dataDir, item.id));
  return publicItem({ ...item, path: `/${number}` });
}

function ensureDataDirectories() {
  return Promise.all([linksDir, endpointsDir, uploadsDir].map((directory) => mkdir(directory, { recursive: true })));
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

async function writePayload(request, path, limit, flags) {
  const tooLarge = new HttpError(413, limit === maxTextBytes ? '文本不能超过 64 KB。' : '文件太大，无法上传。');
  if (Number(request.headers['content-length']) > limit) throw tooLarge;
  let size = 0;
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
  await pipeline(limitedBody(), createWriteStream(path, { flags }));
  return size;
}

async function saveShare(request, url) {
  const kind = url.searchParams.get('kind');
  if (!['file', 'text', 'endpoint'].includes(kind) || request.headers['content-type'] !== 'application/octet-stream') {
    request.resume();
    throw new HttpError(400, '无法识别上传格式。');
  }

  const limit = kind === 'text' ? maxTextBytes : maxFileBytes;

  let path;
  let note;
  let password;
  let seconds;
  try {
    seconds = expirySeconds(url);
    if (kind === 'endpoint') {
      path = endpointPath(url.searchParams.get('path'));
      note = endpointNote(url.searchParams.get('note'));
    } else {
      password = uploadPassword(request, url);
    }
  } catch (error) {
    request.resume();
    throw error;
  }
  const uuid = randomUUID();
  const key = path ? endpointKeyFor(path) : null;
  await ensureDataDirectories();
  const staging = await mkdtemp(join(dataDir, '.upload-'));
  const folder = key ? join(staging, uuid) : staging;

  try {
    if (key) await mkdir(folder);
    const payload = join(folder, 'payload');
    const size = await writePayload(request, payload, limit, 'wx');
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
      ...shareTiming(seconds),
      preview,
      passwordHash: password === undefined ? undefined : hashPassword(uuid, password),
      path,
      note,
    };
    if (key) {
      await writeFile(join(folder, 'meta.json'), JSON.stringify(item));
      try {
        await rename(staging, join(endpointsDir, key));
      } catch (error) {
        if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw new HttpError(409, '该接口路径已存在。');
        throw error;
      }
      return item;
    }
    return { ...await publishShare(folder, item), password };
  } catch (error) {
    request.resume();
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function readItem(id) {
  return readMetadata(join(dataDir, id, 'meta.json'));
}

async function readFileShare(id) {
  const item = await readItem(id);
  if (item.kind !== 'file') throw new HttpError(404, '找不到这个文件分享。');
  return item;
}

async function calculateFileMd5(id) {
  const folder = join(dataDir, id);
  const checksum = join(folder, 'md5');
  const cached = await readFile(checksum, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (/^[a-f0-9]{32}$/.test(cached)) return cached;

  const hash = createHash('md5');
  const temporary = join(folder, `.md5-${randomUUID()}`);
  try {
    for await (const chunk of createReadStream(join(folder, 'payload'))) hash.update(chunk);
    const digest = hash.digest('hex');
    await writeFile(temporary, digest, { flag: 'wx' });
    await rename(temporary, checksum);
    return digest;
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, '找不到这个文件分享。');
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
}

function fileMd5(id) {
  let pending = pendingFileDigests.get(id);
  if (!pending) {
    pending = calculateFileMd5(id).finally(() => pendingFileDigests.delete(id));
    pendingFileDigests.set(id, pending);
  }
  return pending;
}

async function readLinkedItem(number) {
  const { id } = await readMetadata(join(linksDir, number));
  return readItem(id);
}

async function startUpload(url) {
  const size = Number(url.searchParams.get('size') ?? NaN);
  if (!Number.isSafeInteger(size) || size < 0) throw new HttpError(400, '无效的文件大小。');
  if (size > maxFileBytes) throw new HttpError(413, '文件太大，无法上传。');
  const id = randomUUID();
  const folder = join(uploadsDir, id);
  await ensureDataDirectories();
  await mkdir(folder);
  try {
    await writeFile(join(folder, 'payload'), '', { flag: 'wx' });
    await writeFile(join(folder, 'session.json'), JSON.stringify({ size, name: filenameFor(url.searchParams.get('name'), 'file') }));
    return { id, offset: 0 };
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

async function continueUpload(request, url, id, completing) {
  if (activeUploads.has(id)) throw new HttpError(409, '上传正在处理中。');
  activeUploads.add(id);
  try {
    const folder = join(uploadsDir, id);
    const session = await readMetadata(join(folder, 'session.json')).catch((error) => {
      if (error.status === 404) return null;
      throw error;
    });
    if (!session) {
      const item = await readItem(id);
      if (!item.resumable) throw new HttpError(404, '找不到上传记录。');
      if (!completing && request.method === 'GET') return { offset: item.size, complete: true };
      if (!completing || request.method !== 'POST') throw new HttpError(405, '该文件已上传。');
      const number = (await readLinkNumbers()).get(id);
      return { ...publicItem({ ...item, path: `/${number}` }), alreadyComplete: true };
    }

    const payload = join(folder, 'payload');
    const offset = (await stat(payload)).size;
    if (completing && request.method === 'POST') {
      if (offset !== session.size) throw new HttpError(409, '文件尚未上传完整。');
      const password = uploadPassword(request, url);
      const item = {
        id, kind: 'file', resumable: true, name: session.name, size: session.size,
        ...shareTiming(expirySeconds(url)),
        passwordHash: password === undefined ? undefined : hashPassword(id, password),
      };
      const number = (await readLinkNumbers()).get(id);
      return await publishShare(folder, item, number);
    }
    if (completing) throw new HttpError(405, '请使用 POST 完成上传。');
    if (request.method === 'GET') return { offset };
    if (request.method !== 'PATCH') throw new HttpError(405, '该上传操作不受支持。');
    if (request.headers['upload-offset'] !== String(offset)) throw new HttpError(409, '上传位置已更新。');
    const length = Number(request.headers['content-length']);
    if (request.headers['content-type'] !== 'application/octet-stream' || !Number.isSafeInteger(length) ||
        length <= 0 || length > uploadChunkBytes || length > session.size - offset) {
      throw new HttpError(400, '文件分片大小无效。');
    }
    await pipeline(request.iterator({ destroyOnReturn: false }), createWriteStream(payload, { flags: 'a' }));
    return { offset: offset + length };
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, '找不到上传记录。');
    throw error;
  } finally {
    activeUploads.delete(id);
  }
}

async function cleanAbandonedUploads() {
  const ids = await readdir(uploadsDir).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const id of ids) {
    if (!itemIdPattern.test(id) || activeUploads.has(id)) continue;
    activeUploads.add(id);
    try {
      const folder = join(uploadsDir, id);
      const payload = await stat(join(folder, 'payload')).catch((error) => {
        if (error.code === 'ENOENT') return stat(folder);
        throw error;
      });
      if (Date.now() - payload.mtimeMs > uploadRetention) await rm(folder, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally {
      activeUploads.delete(id);
    }
  }
}

function normalizeTag(value) {
  const tag = typeof value === 'string' ? value.trim().normalize() : '';
  if (!tag || tag.length > maxTagLength || /[\p{Cc}\p{Cs}]/u.test(tag)) {
    throw new HttpError(400, `请输入 1 到 ${maxTagLength} 个字符的标签。`);
  }
  return tag;
}

async function readJsonBody(request, limit) {
  if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, '请求必须使用 JSON。');
  }
  if (Number(request.headers['content-length']) > limit) throw new HttpError(413, '请求内容太大。');
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '请求内容太大。');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new HttpError(400, '请求格式无效。');
  }
}

function tagPath(directory, tag) {
  // Lowercase hex preserves distinct tags on case-insensitive filesystems.
  return join(directory, `tag-${Buffer.from(tag).toString('hex')}`);
}

async function readShareTags(directory) {
  const tags = [];
  for (const filename of await readdir(directory)) {
    const match = tagFilenamePattern.exec(filename);
    if (match) tags.push(Buffer.from(match[1], 'hex').toString('utf8'));
  }
  return tags;
}

async function shareTags(request, key) {
  const method = request.method;
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) throw new HttpError(405, '标签操作不受支持。');
  const item = await (linkNumberPattern.test(key) ? readLinkedItem(key) : readItem(key));
  requireAccess(request, item);
  const directory = join(dataDir, item.id);

  try {
    if (method !== 'GET') {
      const body = await readJsonBody(request, maxTagBodyBytes);
      const path = tagPath(directory, normalizeTag(body?.tag));
      if (method === 'POST') {
        await writeFile(path, '', { flag: 'wx' }).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
      } else if (method === 'PATCH') {
        const replacement = tagPath(directory, normalizeTag(body?.replacement));
        await rename(path, replacement).catch((error) => {
          if (error.code === 'ENOENT') throw new HttpError(409, '这个标签已变更，请刷新后重试。');
          throw error;
        });
      } else {
        await rm(path, { force: true });
      }
    }

    const tags = await readShareTags(directory);
    return { tags: tags.sort((first, second) => first.localeCompare(second, 'zh-CN')) };
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, '分享内容不存在。');
    throw error;
  }
}

async function readEndpoint(key, { includePayload = false, id } = {}) {
  const directory = join(endpointsDir, key);
  let file;
  let keepOpen = false;
  try {
    const uuid = (await readdir(directory)).find((name) => itemIdPattern.test(name));
    if (!uuid) return null;
    const folder = join(directory, uuid);
    const item = await readMetadata(join(folder, 'meta.json'));
    if (id && item.id !== id) return null;
    if (includePayload) requireActive(item);
    file = await open(join(folder, 'edit'), 'r').catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    let offset = 0;
    if (file) {
      const header = Buffer.alloc(endpointEditHeaderBytes);
      await file.read(header, 0, header.length, 0);
      const { note } = JSON.parse(header.subarray(0, header.indexOf(0)).toString());
      item.note = note;
      offset = endpointEditHeaderBytes;
      item.size = (await file.stat()).size - offset;
    }
    if (!includePayload) return { item, folder };
    file ??= await open(join(folder, 'payload'), 'r');
    keepOpen = true;
    return { item, file, offset };
  } catch (error) {
    if (error.code === 'ENOENT' || error.status === 404) return null;
    throw error;
  } finally {
    if (!keepOpen) await file?.close();
  }
}

async function editEndpoint(request, url, id) {
  if (request.headers['content-type'] !== 'application/octet-stream') throw new HttpError(415, '请求必须包含接口响应正文。');
  const endpoint = await readEndpoint(endpointId.exec(id)[1], { id });
  if (!endpoint) throw new HttpError(404, '找不到这个接口。');
  requireActive(endpoint.item);
  const note = endpointNote(url.searchParams.get('note'));
  const staging = await mkdtemp(join(dataDir, '.edit-'));
  try {
    // Publish the note and body together with one rename while keeping the payload streamable.
    const snapshot = join(staging, 'edit');
    const header = Buffer.alloc(endpointEditHeaderBytes);
    header.write(JSON.stringify({ note }));
    await writeFile(snapshot, header);
    const size = await writePayload(request, snapshot, maxFileBytes, 'a');
    requireActive(endpoint.item);
    await rename(snapshot, join(endpoint.folder, 'edit'));
    return { ...endpoint.item, note, size };
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, '找不到这个接口。');
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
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
  const { passwordHash, fileIds, resumable, ...visible } = item;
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
  requireActive(item);
  if (item.passwordHash && !hasAccess(request, item)) throw new HttpError(401, '需要验证安全密码。');
}

function isLocalLink(request, url) {
  if (url.origin === shareOrigin || url.host === request.headers.host?.toLowerCase()) return true;
  if (Number(url.port || (url.protocol === 'https:' ? 443 : 80)) !== server.address().port) return false;
  const hostName = url.hostname.replace(/^\[|\]$/g, '');
  return hostName === 'localhost' || Object.values(networkInterfaces()).some((addresses) => (
    addresses.some(({ address }) => address === hostName)
  ));
}

async function localLinkPreview(request, url) {
  const short = shortPathPattern.exec(url.pathname);
  const target = [filePagePattern, downloadPattern, imagePagePattern, videoPagePattern, textPagePattern]
    .map((pattern) => pattern.exec(url.pathname)).find(Boolean);
  if (!short && !target) return { kind: 'page', title: 'MyShare' };
  const item = short ? await readLinkedItem(short[1]) : await readItem(target[1]);
  requireAccess(request, item);
  if (item.kind === 'bundle') return { kind: 'page', title: item.name, description: `${item.fileCount} 个文件` };
  if (item.kind === 'text' && !short?.[2] && !downloadPattern.test(url.pathname)) {
    return { kind: 'page', title: 'MyShare 文本分享', description: textPreview(await readText(item.id)) };
  }
  const format = linkedFileFormat(item.name);
  if (imageType(item)) {
    const dimensions = await localImageDimensions(join(dataDir, item.id, 'payload'));
    requireAccess(request, item);
    return { kind: 'image', title: item.name, format, size: item.size, thumbnail: `/api/image/${item.id}`, ...dimensions };
  }
  return { kind: 'file', title: item.name, format, size: item.size };
}

async function shareLinkPreview(request, item) {
  const body = await readJsonBody(request, 16 * 1024);
  if (typeof body?.url !== 'string') throw new HttpError(400, '请输入要预览的链接。');
  const links = await textShareUrls(item.id);
  const index = links.indexOf(body.url);
  if (index === -1) throw new HttpError(404, '分享文本中没有这个链接。');
  const url = new URL(body.url);
  let preview;
  if (isLocalLink(request, url)) {
    preview = await localLinkPreview(request, url);
  } else {
    try {
      preview = await remoteLinkPreview(url.href);
    } catch (error) {
      throw new HttpError(422, error instanceof LinkPreviewError ? error.message : '链接暂时无法预览。');
    }
  }
  requireAccess(request, item);
  if (preview.kind === 'image' && !preview.thumbnail) {
    return { ...preview, thumbnail: `/api/text/${item.id}/link-image?index=${index}` };
  }
  return preview;
}

async function textShareUrls(id) {
  return [...new Set(findTextLinks(await readText(id)).map(({ url }) => url))];
}

async function sendShareLinkImage(request, response, item, url) {
  if (request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, '请从分享页查看图片。');
  const index = url.searchParams.get('index') ?? '';
  if (!/^\d+$/.test(index)) throw new HttpError(400, '图片链接编号无效。');
  const href = (await textShareUrls(item.id))[Number(index)];
  if (!href || isLocalLink(request, new URL(href))) throw new HttpError(404, '找不到这个外部图片。');
  let image;
  try {
    image = await remoteLinkImage(href);
  } catch (error) {
    throw new HttpError(422, error instanceof LinkPreviewError ? error.message : '图片暂时无法预览。');
  }
  requireAccess(request, item);
  if (response.destroyed) return;
  response.writeHead(200, {
    'Content-Type': image.type,
    'Content-Length': image.bytes.length,
    'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  response.end(image.bytes);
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
  requireActive(item);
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

  let previewKind = item.kind === 'text' ? 'text' : imageType(item) ? 'image' : videoType(item) ? 'video' : null;
  if (action === 'preview' && item.kind === 'file') previewKind ??= 'file';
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
  return items.sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id));
}

function normalizeSearch(value) {
  return value.normalize('NFKC').toLowerCase();
}

async function searchShares(items, query) {
  const words = normalizeSearch(query ?? '').match(/\S+/gu);
  if (!words) return items;

  const matches = [];
  for (const item of items) {
    let decodedPath = item.path;
    if (decodedPath) {
      try { decodedPath = decodeURI(decodedPath); } catch { /* Search the stored path. */ }
    }
    const metadata = normalizeSearch([item.name, item.path, decodedPath, item.note, item.preview].join('\n'));
    const missing = words.filter((word) => !metadata.includes(word));
    if (!missing.length) {
      matches.push(item);
      continue;
    }
    if (item.secure || (item.kind !== 'file' && item.kind !== 'text')) continue;

    try {
      requireActive(item);
      const tags = normalizeSearch((await readShareTags(join(dataDir, item.id))).join('\n'));
      const remaining = missing.filter((word) => !tags.includes(word));
      if (!remaining.length) {
        matches.push(item);
      } else if (item.kind === 'text') {
        const content = normalizeSearch(await readText(item.id));
        if (remaining.every((word) => content.includes(word))) matches.push(item);
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && ![404, 410].includes(error.status)) throw error;
    }
  }
  return matches;
}

function positivePageNumber(value, fallback) {
  if (value === null) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
    throw new HttpError(400, '页码和每页条数必须为正整数。');
  }
  return number;
}

async function pagedShares(params) {
  const requestedPage = positivePageNumber(params.get('page'), 1);
  const pageSize = positivePageNumber(params.get('pageSize'), defaultSharePageSize);
  if (pageSize > maxSharePageSize) throw new HttpError(400, `每页最多 ${maxSharePageSize} 条分享。`);

  const allItems = await listItems().catch(async (error) => {
    if (error.code !== 'ENOENT' && error.status !== 404) throw error;
    await ensureDataDirectories();
    return listItems();
  });
  const matched = await searchShares(allItems, params.get('q'));
  const total = matched.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;
  const now = Date.now();
  const bundleEligibleCount = allItems.filter((item) => (
    item.kind === 'file' && !item.secure && (!item.expiresAt || Date.parse(item.expiresAt) > now)
  )).length;
  return { items: matched.slice(offset, offset + pageSize), page, pageSize, total, totalPages, bundleEligibleCount };
}

async function bundleFiles(bundle) {
  const files = [];
  for (const id of bundle.fileIds) {
    try {
      const item = await readItem(id);
      requireActive(item);
      if (item.kind === 'file' && !item.passwordHash) files.push(item);
    } catch (error) {
      if (![404, 410].includes(error.status)) throw error;
    }
  }
  return files;
}

async function saveBundle(request, url) {
  const body = await readJsonBody(request, 16 * 1024);
  if (!Array.isArray(body?.fileIds) || body.fileIds.length > 100 ||
      body.fileIds.some((id) => typeof id !== 'string' || !itemIdPattern.test(id))) {
    throw new HttpError(400, '请选择 2 到 100 个文件。');
  }
  const fileIds = [...new Set(body.fileIds)];
  if (fileIds.length < 2) throw new HttpError(400, '请至少选择两个文件。');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length > 80) throw new HttpError(400, '组合名称不能超过 80 个字符。');
  const item = {
    id: randomUUID(), kind: 'bundle', name: filenameFor(name || '文件组合', 'file'),
    fileIds, fileCount: fileIds.length, ...shareTiming(expirySeconds(url)),
  };
  if ((await bundleFiles(item)).length !== fileIds.length) throw new HttpError(409, '请选择仍可访问的公开文件。');
  const staging = await mkdtemp(join(dataDir, '.bundle-'));
  try {
    return await publishShare(staging, item);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

function archiveEntryName(name, names) {
  const safe = filenameFor(name, 'file');
  const extension = extname(safe);
  const stem = safe.slice(0, safe.length - extension.length);
  let entry = safe;
  for (let index = 2; names.has(entry.normalize('NFC').toLowerCase()); index++) {
    entry = `${stem} (${index})${extension}`;
  }
  names.add(entry.normalize('NFC').toLowerCase());
  return entry;
}

function attachmentName(name, fallback) {
  const value = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${value}`;
}

async function downloadBundle(request, response, item) {
  const files = await bundleFiles(item);
  const opened = [];
  let source;
  try {
    for (const file of files) {
      try {
        opened.push({ item: file, handle: await open(join(dataDir, file.id, 'payload'), 'r') });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (!opened.length) throw new HttpError(404, '这个组合中没有可下载的文件。');
    requireActive(item);
    const headers = {
      'Content-Type': 'application/zip',
      'Content-Disposition': attachmentName(`${item.name}.zip`, 'bundle.zip'),
    };
    if (response.destroyed) return;
    response.writeHead(200, headers);
    if (request.method === 'HEAD') {
      response.end();
      return;
    }

    const zip = new yazl.ZipFile();
    zip.on('error', (error) => zip.outputStream.destroy(error));
    const names = new Set();
    for (const file of opened) {
      zip.addReadStreamLazy(archiveEntryName(file.item.name, names), { compress: false, size: file.item.size }, (callback) => {
        source = file.handle.createReadStream();
        source.once('error', (error) => zip.outputStream.destroy(error));
        callback(null, source);
      });
    }
    zip.end();
    await pipeline(zip.outputStream, response);
  } finally {
    source?.destroy();
    await Promise.all(opened.map(({ handle }) => handle.close()));
  }
}

function download(request, response, item) {
  requireAccess(request, item);
  if (item.kind === 'bundle') return downloadBundle(request, response, item);
  return sendPayload(request, response, join(dataDir, item.id, 'payload'), item.size, {
    'Content-Type': item.kind === 'text' ? 'text/plain; charset=utf-8' : 'application/octet-stream',
    'Content-Disposition': attachmentName(item.name, item.kind === 'text' ? 'share.txt' : 'download'),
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
  if (request.method === 'HEAD') {
    response.writeHead(200, { ...headers, 'Content-Length': size });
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
  await sendOpenedPayload(response, file, size, headers, range);
}

async function sendOpenedPayload(response, file, size, headers, range = null, offset = 0) {
  const payloadHeaders = { ...headers, 'Content-Length': range ? range.end - range.start + 1 : size };
  let stream;
  try {
    if (response.destroyed) return;
    response.writeHead(range ? 206 : 200, payloadHeaders);
    stream = file.createReadStream(range ?? { start: offset });
    await pipeline(stream, response);
  } finally {
    stream?.destroy();
    await file.close();
  }
}

async function sendAsset(request, response, [path, type], status = 200) {
  const body = await readFile(path);
  response.writeHead(status, { 'Content-Type': type, 'Content-Length': body.length });
  response.end(request.method === 'GET' ? body : undefined);
}

const shareOrigin = configuredShareOrigin();
await ensureDataDirectories();
await assignLinksToExistingItems();
await cleanAbandonedUploads();
setInterval(() => { void cleanAbandonedUploads().catch(console.error); }, 60 * 60_000).unref();

const server = createServer({ requestTimeout: 0, headersTimeout: 60_000 }, async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");

  let url;
  try {
    url = new URL(request.url, 'http://localhost');
    if (request.method === 'POST' && url.pathname === '/api/shares') {
      sendJson(response, 201, await saveShare(request, url));
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/uploads') {
      request.resume();
      if (request.headers['content-type'] !== 'application/json') throw new HttpError(415, '请求必须使用 JSON。');
      sendJson(response, 201, await startUpload(url));
      return;
    }

    const uploadMatch = uploadPattern.exec(url.pathname);
    if (uploadMatch) {
      try {
        if (uploadMatch[2] && request.method === 'POST' && request.headers['content-type'] !== 'application/json') {
          throw new HttpError(415, '请求必须使用 JSON。');
        }
        sendJson(response, 200, await continueUpload(request, url, uploadMatch[1], Boolean(uploadMatch[2])));
      } finally {
        request.resume();
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/bundles') {
      try {
        sendJson(response, 201, await saveBundle(request, url));
      } finally {
        request.resume();
      }
      return;
    }

    const bundleMatch = bundlePattern.exec(url.pathname);
    if (request.method === 'GET' && bundleMatch) {
      const item = await readLinkedItem(bundleMatch[1]);
      if (item.kind !== 'bundle') throw new HttpError(404, '找不到这个组合。');
      requireAccess(request, item);
      const files = await bundleFiles(item);
      sendJson(response, 200, {
        id: item.id, name: item.name, fileCount: item.fileCount, downloadPath: `/${bundleMatch[1]}/d`,
        files: files.map((file) => ({ name: file.name, size: file.size, path: `/d/${file.id}` })),
      });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/shares') {
      const localOrigin = lanOrigin(server.address().port);
      const shares = await pagedShares(url.searchParams);
      sendJson(response, 200, {
        serverIp: serverIp(request, localOrigin),
        ...shares,
        maxFileBytes,
        uploadChunkBytes,
        serverTime: Date.now(),
        shareOrigin,
        lanOrigin: localOrigin,
      });
      return;
    }

    const tagsMatch = tagsPattern.exec(url.pathname);
    if (tagsMatch) {
      try {
        sendJson(response, 200, await shareTags(request, tagsMatch[1]));
      } finally {
        request.resume();
      }
      return;
    }

    const deleteMatch = deletePattern.exec(url.pathname);
    if (deleteMatch && endpointId.test(deleteMatch[1]) && ['GET', 'PUT'].includes(request.method)) {
      try {
        if (request.method === 'PUT') {
          sendJson(response, 200, await editEndpoint(request, url, deleteMatch[1]));
        } else {
          const endpoint = await readEndpoint(endpointId.exec(deleteMatch[1])[1], { includePayload: true, id: deleteMatch[1] });
          if (!endpoint) throw new HttpError(404, '找不到这个接口。');
          await sendOpenedPayload(response, endpoint.file, endpoint.item.size, {
            'Content-Type': 'application/octet-stream',
            'X-Share-Note': encodeURIComponent(endpoint.item.note ?? ''),
          }, null, endpoint.offset);
        }
      } finally {
        request.resume();
      }
      return;
    }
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

    const fileMatch = fileApiPattern.exec(url.pathname);
    if (request.method === 'GET' && fileMatch) {
      const item = await readFileShare(fileMatch[1]);
      requireAccess(request, item);
      if (fileMatch[2] === '/md5') {
        const md5 = await fileMd5(item.id);
        requireAccess(request, item);
        sendJson(response, 200, { md5 });
      } else if (fileMatch[2] === '/preview') {
        try {
          const preview = await readFilePreview(item, join(dataDir, item.id, 'payload'));
          requireAccess(request, item);
          sendJson(response, 200, preview);
        } catch (error) {
          if (error instanceof FilePreviewError) throw new HttpError(422, error.message);
          if (error.code === 'ENOENT') throw new HttpError(404, '找不到这个文件分享。');
          throw error;
        }
      } else {
        sendJson(response, 200, {
          name: item.name, size: item.size, createdAt: item.createdAt, expiresAt: item.expiresAt,
          secure: Boolean(item.passwordHash), imageUrl: imageType(item) ? `/api/image/${item.id}` : undefined,
          downloadPath: `/d/${item.id}`,
          previewKind: filePreviewKind(item.name),
        });
      }
      return;
    }

    const textMatch = textApiPattern.exec(url.pathname);
    if (textMatch && request.method === (textMatch[2] === '/link-preview' ? 'POST' : 'GET')) {
      const key = textMatch[1];
      const short = linkNumberPattern.test(key);
      const item = short ? await readLinkedItem(key) : await readItem(key);
      if (item.kind !== 'text') throw new HttpError(404, '找不到这条文本分享。');
      requireAccess(request, item);
      if (textMatch[2] === '/link-preview') {
        try {
          sendJson(response, 200, await shareLinkPreview(request, item));
        } finally {
          request.resume();
        }
        return;
      }
      if (textMatch[2] === '/link-image') {
        await sendShareLinkImage(request, response, item, url);
        return;
      }
      sendJson(response, 200, {
        id: item.id, name: item.name,
        secure: Boolean(item.passwordHash),
        content: await readText(item.id),
        downloadPath: short ? `/${key}/d` : `/d/${key}`,
      });
      return;
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const fileDetails = filePagePattern.exec(url.pathname);
      if (fileDetails) {
        requireActive(await readFileShare(fileDetails[1]));
        await sendAsset(request, response, filePage);
        return;
      }
      const videoPreview = videoPagePattern.exec(url.pathname);
      if (videoPreview) {
        const item = await readItem(videoPreview[1]);
        if (!videoType(item)) throw new HttpError(404, '找不到可预览的视频。');
        requireActive(item);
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
        requireActive(item);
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
        requireActive(item);
        if (item.passwordHash && !shortMatch[2]) await sendAsset(request, response, securePage);
        else if (item.kind === 'text' && !shortMatch[2]) await sendAsset(request, response, textPage);
        else if (item.kind === 'bundle' && !shortMatch[2]) await sendAsset(request, response, bundlePage);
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
        requireActive(item);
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
    const endpointMethod = request.method === 'GET' || request.method === 'POST';
    const endpoint = await readEndpoint(endpointKeyFor(canonicalPath(url.pathname)), { includePayload: endpointMethod });
    if (endpoint) {
      if (!endpointMethod) {
        requireActive(endpoint.item);
        response.setHeader('Allow', 'GET, POST');
        throw new HttpError(405, '该接口支持 GET 和 POST。');
      }
      await sendOpenedPayload(response, endpoint.file, endpoint.item.size, { 'Content-Type': 'application/json; charset=utf-8' }, null, endpoint.offset);
      return;
    }
    throw new HttpError(404, '页面不存在。');
  } catch (error) {
    if (!(error instanceof HttpError) && !['ABORT_ERR', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) {
      console.error(error);
    }
    if (!response.headersSent && !response.destroyed) {
      if (error.status === 410 && url && ['GET', 'HEAD'].includes(request.method) &&
          [shortPathPattern, downloadPattern, filePagePattern, textPagePattern, imagePagePattern, videoPagePattern].some((pattern) => pattern.test(url.pathname))) {
        try {
          await sendAsset(request, response, expiredPage, 410);
          return;
        } catch (assetError) {
          console.error(assetError);
        }
      }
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
