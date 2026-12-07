import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import MarkdownIt from 'markdown-it';
import yauzl from 'yauzl';

const run = promisify(execFile);
const textLimit = 512 * 1024;
const directoryLimit = 1024 * 1024;
const entryLimit = 300;
const tarSuffix = /\.(?:tar(?:\.(?:gz|bz2|xz|zst))?|tgz|tbz2?|txz|tzst)$/i;
const markdown = new MarkdownIt({ html: false, linkify: false, maxNesting: 20 }).disable('image');
const collator = new Intl.Collator('zh-CN', { numeric: true });

export class FilePreviewError extends Error {}

export function filePreviewKind(name) {
  const extension = extname(name).toLowerCase();
  if (extension === '.json') return 'json';
  if (extension === '.log' || extension === '.csv') return 'text';
  if (extension === '.md' || extension === '.markdown' || extension === '.mdx') return 'markdown';
  if (['.zip', '.7z', '.rar'].includes(extension) || tarSuffix.test(name)) return 'archive';
}

function decodeText(bytes, truncated) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    const fallback = encoding === 'utf-8' ? 'gb18030' : encoding;
    return new TextDecoder(fallback).decode(bytes, { stream: truncated });
  }
}

function formatJson(source) {
  JSON.parse(source);
  // Format tokens directly to retain large numbers, key ordering, and escaped string values.
  const pieces = [];
  let depth = 0;
  let length = 0;
  let previous;
  for (const [token] of source.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/gu)) {
    const closing = token === '}' || token === ']';
    if (closing) depth--;
    const opening = previous === '{' || previous === '[';
    const line = previous === ',' || (closing ? !opening : opening);
    const spacing = line ? `\n${'  '.repeat(Math.min(depth, 20))}` : previous === ':' ? ' ' : '';
    length += spacing.length + token.length;
    if (length > textLimit * 2) return source;
    pieces.push(spacing, token);
    if (token === '{' || token === '[') depth++;
    previous = token;
  }
  return pieces.join('');
}

function addArchiveEntry(listing, path) {
  const normalized = path.replaceAll('\\', '/');
  const segments = normalized.split('/').filter((part) => part && part !== '.');
  if (segments.length === 0 || segments.includes('..')) return true;
  let level = listing.entries;
  for (const [index, name] of segments.slice(0, 2).entries()) {
    const directory = index < segments.length - 1 || normalized.endsWith('/');
    let entry = level.get(name);
    if (!entry) {
      if (listing.count >= entryLimit) return false;
      entry = { name, directory, children: new Map() };
      level.set(name, entry);
      listing.count++;
    } else if (directory) {
      entry.directory = true;
    }
    level = entry.children;
  }
  return true;
}

function sortedEntries(entries) {
  return [...entries.values()]
    .sort((a, b) => Number(b.directory) - Number(a.directory) || collator.compare(a.name, b.name))
    .map(({ name, directory, children }) => children.size
      ? { name, directory, children: sortedEntries(children) }
      : { name, directory });
}

async function listZip(path, directory) {
  const zip = await yauzl.openPromise(path);
  let bytes = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      bytes += Buffer.byteLength(entry.fileName) + 1;
      if (bytes > directoryLimit || !addArchiveEntry(directory, entry.fileName)) return true;
    }
    return false;
  } finally {
    zip.close();
  }
}

async function readArchiveList(tool, path) {
  try {
    const { stdout } = await run(tool, ['-t', '-f', path], {
      encoding: 'utf8', maxBuffer: directoryLimit, timeout: 8_000, killSignal: 'SIGKILL',
      env: { ...process.env, TAR_OPTIONS: '' },
    });
    return { stdout, truncated: false };
  } catch (error) {
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && !error.killed) throw error;
    const output = error.stdout ?? '';
    return { stdout: output.slice(0, output.lastIndexOf('\n') + 1), truncated: true };
  }
}

async function listArchive(path, name, directory) {
  let listing;
  try {
    listing = await readArchiveList('bsdtar', path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!tarSuffix.test(name)) throw new FilePreviewError('服务器需要 bsdtar 才能预览此压缩包，可以下载原文件。');
    listing = await readArchiveList('tar', path);
  }
  for (const line of listing.stdout.split(/\r?\n/u)) {
    if (!addArchiveEntry(directory, line)) return true;
  }
  return listing.truncated;
}

export async function readFilePreview(file, path) {
  const kind = filePreviewKind(file.name);
  if (!kind) throw new FilePreviewError('此文件类型暂不支持内容预览。');

  if (kind === 'archive') {
    const listing = { entries: new Map(), count: 0 };
    try {
      const truncated = /\.zip$/i.test(file.name) ? await listZip(path, listing) : await listArchive(path, file.name, listing);
      return { kind, entries: sortedEntries(listing.entries), truncated };
    } catch (error) {
      if (error instanceof FilePreviewError) throw error;
      throw new FilePreviewError('无法读取压缩包目录，可以下载原文件。');
    }
  }

  const chunks = [];
  for await (const chunk of createReadStream(path, { end: textLimit - 1 })) chunks.push(chunk);
  const truncated = file.size > textLimit;
  const content = decodeText(Buffer.concat(chunks), truncated);
  if (kind === 'markdown') return { kind, html: markdown.render(content), truncated };
  if (kind === 'json' && !truncated) {
    try {
      return { kind, content: formatJson(content), truncated };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return { kind: 'text', content, invalidJson: true, truncated };
    }
  }
  return { kind: 'text', content, truncated };
}
