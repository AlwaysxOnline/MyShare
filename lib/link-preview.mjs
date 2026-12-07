import { lookup } from 'node:dns/promises';
import { createReadStream } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { createBrotliDecompress, createUnzip } from 'node:zlib';
import { Parser } from 'htmlparser2';
import probeSize from 'probe-image-size/sync.js';

const previewLimit = 256 * 1024;
const imageLimit = 8 * 1024 * 1024;
const cacheLifetime = 5 * 60_000;
const cache = new Map();
const pending = new Map();
const pendingImages = new Map();
const imageTypes = new Set([
  'image/avif', 'image/apng', 'image/bmp', 'image/gif', 'image/heic', 'image/heif', 'image/jpeg',
  'image/jxl', 'image/png', 'image/svg+xml', 'image/tiff', 'image/vnd.microsoft.icon', 'image/webp', 'image/x-icon',
]);
const specialAddresses = new BlockList();
const syntheticAddresses = new BlockList();
const globalIPv6 = new BlockList();
syntheticAddresses.addSubnet('198.18.0.0', 15);
globalIPv6.addSubnet('2000::', 3, 'ipv6');
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20',
]) {
  const [address, prefix] = cidr.split('/');
  specialAddresses.addSubnet(address, Number(prefix), isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

export class LinkPreviewError extends Error {}

export function linkedFileFormat(name, type = '') {
  const extension = /\.(tar\.(?:gz|bz2|xz|zst)|[a-z0-9]{1,12})$/i.exec(name)?.[1];
  return extension?.toUpperCase() || (type !== 'application/octet-stream' ? type : '');
}

async function readPrefix(stream, limit = previewLimit) {
  const parts = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const part = chunk.subarray(0, limit - bytes);
    parts.push(part);
    bytes += part.length;
    if (bytes === limit) break;
  }
  return Buffer.concat(parts, bytes);
}

function probeImage(bytes) {
  try {
    return probeSize(bytes);
  } catch {
    return null;
  }
}

function dimensionsOf(bytes) {
  const image = probeImage(bytes);
  if (!image || image.wUnits !== 'px' || image.hUnits !== 'px' ||
      !Number.isFinite(image.width) || !Number.isFinite(image.height) || image.width <= 0 || image.height <= 0) return {};
  const rotated = [5, 6, 7, 8].includes(image.orientation);
  return { width: rotated ? image.height : image.width, height: rotated ? image.width : image.height };
}

export async function localImageDimensions(path) {
  return dimensionsOf(await readPrefix(createReadStream(path, { end: previewLimit - 1 })));
}

function publiclyReachable({ address, family }) {
  if (family === 4) return !specialAddresses.check(address, 'ipv4');
  return family === 6 && globalIPv6.check(address, 'ipv6') && !specialAddresses.check(address, 'ipv6');
}

async function resolvePublicDns(hostname, signal) {
  // Some DNS proxies return a synthetic address in the benchmark range. Resolve the
  // name independently and connect only to a validated public address.
  const resolver = new URL('https://cloudflare-dns.com/dns-query');
  resolver.searchParams.set('name', hostname);
  const address = { address: '1.1.1.1', family: 4 };
  for (const type of ['A', 'AAAA']) {
    resolver.searchParams.set('type', type);
    const response = await requestAddress(resolver, address, signal, { Accept: 'application/dns-json' });
    try {
      if (response.statusCode !== 200) break;
      const answer = JSON.parse(await readPrefix(response));
      const records = (answer.Answer ?? []).filter(({ type }) => type === 1 || type === 28)
        .map(({ data }) => ({ address: data, family: isIP(data) })).filter(publiclyReachable);
      if (records.length) return records;
    } finally {
      response.destroy();
    }
  }
  return [];
}

async function publicAddress(url, signal) {
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password) {
    throw new LinkPreviewError('此地址可直接打开。');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  signal.throwIfAborted();
  let records;
  if (family) {
    records = [{ address: hostname, family }];
  } else {
    let abort;
    try {
      records = await Promise.race([
        lookup(hostname, { all: true }),
        new Promise((_, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
    }
  }
  let allowed = records.filter(publiclyReachable);
  if (!family && !allowed.length && hostname.includes('.') && !/\.(?:localhost|local|internal|home\.arpa|test|invalid|example|onion)\.?$/i.test(hostname) &&
      records.length && records.every(({ address, family }) => family === 4 && syntheticAddresses.check(address))) {
    allowed = await resolvePublicDns(hostname, signal);
  }
  const target = allowed.find((record) => record.family === 4) ?? allowed[0];
  if (!target) throw new LinkPreviewError('此地址可直接打开。');
  return target;
}

function requestAddress(url, target, signal, headers = {}) {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      agent: false,
      family: target.family,
      signal,
      // Connect to the address that was checked, preserving the URL host for TLS and HTTP.
      lookup(_hostname, options, callback) {
        if (options.all) callback(null, [target]);
        else callback(null, target.address, target.family);
      },
      headers: { 'User-Agent': 'MyShare Link Preview', 'Accept-Encoding': 'identity', ...headers },
    }, resolve);
    outgoing.once('error', reject);
    outgoing.end();
  });
}

function fileName(url, disposition) {
  const encoded = /\bfilename\*=UTF-8'[^']*'([^;]+)/i.exec(disposition)?.[1];
  const name = /\bfilename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(disposition);
  const plain = (name?.[1] ?? name?.[2])?.trim();
  if (plain && !encoded) return plain;
  const part = encoded?.trim() || url.pathname.split('/').at(-1);
  try { return decodeURIComponent(part); } catch { return part; }
}

function contentSize(headers) {
  if (headers['content-encoding'] && headers['content-encoding'] !== 'identity') return undefined;
  const length = /\/(\d+)$/.exec(headers['content-range'] ?? '')?.[1] ?? headers['content-length'];
  const size = Number(length);
  if (length !== undefined && Number.isSafeInteger(size) && size >= 0) return size;
}

async function bodyPrefix(response, limit = previewLimit) {
  const encoding = response.headers['content-encoding'];
  const decoder = encoding === 'br' ? createBrotliDecompress() : ['gzip', 'deflate'].includes(encoding) ? createUnzip() : null;
  if (!decoder) return readPrefix(response, limit);
  response.once('error', (error) => decoder.destroy(error));
  try {
    return await readPrefix(response.pipe(decoder), limit);
  } finally {
    decoder.destroy();
  }
}

function pageDetails(bytes, contentType) {
  const encoding = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1];
  let html;
  try { html = new TextDecoder(encoding).decode(bytes); } catch { html = bytes.toString('utf8'); }
  const metadata = new Map();
  let title = '';
  let inTitle = false;
  let inHead = true;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === 'body') inHead = false;
      if (!inHead) return;
      if (name === 'title') inTitle = true;
      if (name === 'meta' && attrs.content) {
        const key = (attrs.property || attrs.name || '').toLowerCase();
        if (!metadata.has(key)) metadata.set(key, attrs.content);
      }
    },
    ontext(value) { if (inHead && inTitle) title += value; },
    onclosetag(name) { if (name === 'title') inTitle = false; },
  });
  parser.end(html);
  const clean = (value, length) => value?.replace(/\s+/gu, ' ').trim().slice(0, length);
  return {
    title: clean(metadata.get('og:title') || metadata.get('twitter:title') || title, 160),
    description: clean(metadata.get('og:description') || metadata.get('description') || metadata.get('twitter:description'), 320),
  };
}

async function openPublicResponse(href, signal, headers) {
  let url = new URL(href);
  for (let hop = 0; hop <= 4; hop++) {
    const target = await publicAddress(url, signal);
    const response = await requestAddress(url, target, signal, headers);
    if (response.statusCode >= 200 && response.statusCode < 300) return { url, response };
    response.destroy();
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
      url = new URL(response.headers.location, url);
    } else {
      throw new LinkPreviewError('链接暂时无法预览。');
    }
  }
  throw new LinkPreviewError('链接暂时无法预览。');
}

async function fetchPreview(href) {
  const { url, response } = await openPublicResponse(href, AbortSignal.timeout(6500));
  try {
    const contentType = response.headers['content-type'] ?? '';
    const type = contentType.split(';', 1)[0].trim().toLowerCase();
    const disposition = response.headers['content-disposition'] ?? '';
    const name = fileName(url, disposition).slice(0, 200);
    const format = linkedFileFormat(name, type);
    if (!/^attachment\b/i.test(disposition) && (['text/html', 'application/xhtml+xml'].includes(type) || (!type && !format))) {
      return { kind: 'page', ...pageDetails(await bodyPrefix(response), contentType) };
    }
    const size = contentSize(response.headers);
    if (type.startsWith('image/') || /^(?:PNG|APNG|JPE?G|GIF|WEBP|AVIF|HEIC|HEIF|SVG|BMP|TIFF?|ICO)$/i.test(format)) {
      return { kind: 'image', title: name, format, size, ...dimensionsOf(await bodyPrefix(response)) };
    }
    return { kind: 'file', title: name, format, size };
  } finally {
    response.destroy();
  }
}

export async function remoteLinkPreview(href) {
  const url = new URL(href);
  url.hash = '';
  const key = url.href;
  const cached = cache.get(key);
  if (cached && cached.until > Date.now()) return cached.preview;
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 8) throw new LinkPreviewError('预览请求较多，请稍后重试。');

  const job = fetchPreview(key).then((preview) => {
    if (cache.size >= 128) cache.delete(cache.keys().next().value);
    cache.set(key, { preview, until: Date.now() + cacheLifetime });
    return preview;
  }).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

async function fetchImage(href, preview) {
  const tooLarge = new LinkPreviewError('图片较大，可打开原图。');
  if (preview.size > imageLimit) throw tooLarge;
  const { response } = await openPublicResponse(href, AbortSignal.timeout(10000), { Accept: 'image/*' });
  try {
    if (response.statusCode !== 200) throw new LinkPreviewError('链接未返回完整图片。');
    if (contentSize(response.headers) > imageLimit) throw tooLarge;
    const declared = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() ?? '';
    if (declared && !imageTypes.has(declared) && !['application/octet-stream', 'application/xml', 'text/xml'].includes(declared)) {
      throw new LinkPreviewError('链接未返回可预览的图片。');
    }
    const bytes = await bodyPrefix(response, imageLimit + 1);
    if (bytes.length > imageLimit) throw tooLarge;
    const type = probeImage(bytes)?.mime ?? declared;
    if (!bytes.length || !imageTypes.has(type)) throw new LinkPreviewError('链接未返回可预览的图片。');
    return { bytes, type };
  } finally {
    response.destroy();
  }
}

export async function remoteLinkImage(href) {
  const url = new URL(href);
  url.hash = '';
  const key = url.href;
  const preview = await remoteLinkPreview(key);
  if (preview.kind !== 'image') throw new LinkPreviewError('链接未返回可预览的图片。');
  if (pendingImages.has(key)) return pendingImages.get(key);
  if (pendingImages.size >= 8) throw new LinkPreviewError('图片较多，可打开原图。');
  const job = fetchImage(key, preview).finally(() => pendingImages.delete(key));
  pendingImages.set(key, job);
  return job;
}
