import { byteLabel } from './file-formats.js';
import { requestJson } from './upload.js';

function previewRow(url) {
  const row = document.createElement('li');
  const body = document.createElement('div');
  const link = document.createElement('a');
  link.className = 'text-link-title';
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = new URL(url).host;
  const source = document.createElement('p');
  source.className = 'text-link-source';
  source.textContent = url;
  source.title = url;
  const summary = document.createElement('p');
  summary.className = 'text-link-summary';
  summary.textContent = '正在读取预览…';
  const imageLink = document.createElement('a');
  imageLink.className = 'text-link-image';
  imageLink.href = url;
  imageLink.target = '_blank';
  imageLink.rel = 'noopener noreferrer';
  imageLink.hidden = true;
  const image = document.createElement('img');
  image.loading = 'lazy';
  image.decoding = 'async';
  imageLink.append(image);
  body.append(link, source, summary, imageLink);
  row.append(body);
  return { row, link, imageLink, image, summary };
}

function displayPreview(card, preview) {
  if (preview.title) card.link.textContent = preview.title;
  if (preview.kind === 'page') {
    card.summary.textContent = preview.description || '';
    card.summary.hidden = !preview.description;
    return;
  }
  const properties = [preview.format || (preview.kind === 'image' ? '图片' : '文件')];
  if (Number.isFinite(preview.size)) properties.push(byteLabel(preview.size));
  else properties.push('大小未提供');
  if (preview.kind === 'image') {
    properties.push(preview.width && preview.height ? `${preview.width} × ${preview.height} px` : '分辨率未提供');
    if (/^\/api\/(?:image\/[a-f0-9-]{36}|text\/[a-f0-9-]{36}\/link-image\?index=\d+)$/.test(preview.thumbnail ?? '')) {
      card.image.alt = preview.title || '链接图片';
      card.imageLink.setAttribute('aria-label', preview.title ? `打开原图 ${preview.title}` : '打开原图');
      if (Number.isSafeInteger(preview.width) && Number.isSafeInteger(preview.height)) {
        card.image.width = preview.width;
        card.image.height = preview.height;
      }
      card.image.addEventListener('error', () => {
        card.imageLink.hidden = true;
        card.summary.textContent = `${properties.join(' · ')} · 可打开原图`;
      }, { once: true });
      card.imageLink.hidden = false;
      card.image.src = preview.thumbnail;
    }
  }
  card.summary.textContent = properties.join(' · ');
}

export function bindTextLinkCards(key) {
  const section = document.getElementById('text-link-previews');
  const list = document.getElementById('text-link-cards');
  let observer;
  let controller;

  return (links) => {
    observer?.disconnect();
    controller?.abort();
    const request = new AbortController();
    controller = request;
    list.replaceChildren();
    const urls = [...new Set(links.map(({ url }) => url))];
    section.hidden = !urls.length;
    if (!urls.length) return;

    const queued = [];
    const cards = new Map();
    let active = 0;
    async function loadCard(url, card) {
      try {
        const preview = await requestJson(`/api/text/${key}/link-preview`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }), signal: request.signal,
        });
        displayPreview(card, preview);
      } catch (error) {
        if (request.signal.aborted) return;
        card.summary.textContent = error.status === 401 ? '需要密码验证，可直接打开链接。' : error.message || '链接暂时无法预览。';
      } finally {
        active--;
        loadQueued();
      }
    }

    function loadQueued() {
      while (!request.signal.aborted && active < 3 && queued.length) {
        const { url, card } = queued.shift();
        active++;
        void loadCard(url, card);
      }
    }

    observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver((changes, watcher) => {
      for (const entry of changes) {
        if (!entry.isIntersecting) continue;
        watcher.unobserve(entry.target);
        queued.push(cards.get(entry.target));
      }
      loadQueued();
    }, { rootMargin: '600px' }) : undefined;
    for (const url of urls) {
      const card = previewRow(url);
      const entry = { url, card };
      list.append(card.row);
      if (observer) {
        cards.set(card.row, entry);
        observer.observe(card.row);
      } else queued.push(entry);
    }
    loadQueued();
  };
}
