import { copyText } from './clipboard.js';
import { askForPassword, requestShareAccess, requestShareAccessDuringGesture } from './password.js';

const byId = (id) => document.getElementById(id);
const fileInput = byId('file-input');
const chooseFiles = byId('choose-files');
const dropZone = byId('drop-zone');
const textForm = byId('text-form');
const textContent = byId('text-content');
const submitText = byId('submit-text');
const endpointForm = byId('endpoint-form');
const endpointPath = byId('endpoint-path');
const endpointNote = byId('endpoint-note');
const endpointContent = byId('endpoint-content');
const submitEndpoint = byId('submit-endpoint');
const uploadProgress = byId('upload-progress');
const progressBar = byId('progress-bar');
const uploadMessage = byId('upload-message');
const shareList = byId('share-list');
const refreshButton = byId('refresh');
const homeQrButton = byId('home-qr');
const dialog = byId('share-dialog');
const dialogUrl = byId('dialog-url');
const dialogMessage = byId('dialog-message');
const qrCanvas = byId('qr-canvas');
const deleteDialog = byId('delete-dialog');
const deleteConfirm = byId('delete-confirm');
const deleteCancel = byId('delete-cancel');
const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
const localPage = /^(localhost|127\.[\d.]+|\[::1\])$/i.test(location.hostname);
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const textCopyPreloads = new WeakMap();
const textCopyObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries, observer) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    observer.unobserve(entry.target);
    textCopyPreloads.get(entry.target)?.();
  }
}) : null;
const fileFormats = [
  { suffix: /^(?:doc|docx|docm|dot|dotx|dotm)$/, group: '文档', icon: 'word', label: 'Word 文档' },
  { suffix: /^(?:md|markdown|mdx)$/, group: '文档', icon: 'markdown', label: 'Markdown 文档' },
  { suffix: /^pdf$/, group: '文档', icon: 'pdf', label: 'PDF 文档' },
  { suffix: /^(?:xlsx?|xlsm|ods|numbers|csv|tsv)$/, group: '文档', icon: 'sheet', label: '表格' },
  { suffix: /^(?:pptx?|pptm|odp|key)$/, group: '文档', icon: 'slides', label: '演示文稿' },
  { suffix: /^(?:txt|log|rtf|odt|pages|epub)$/, group: '文档', icon: 'document', label: '文档' },
  { suffix: /^(?:mp4|m4v|mov|mkv|webm|avi|wmv|flv|mpeg|mpg|3gp|mts|m2ts)$/, group: '视频', icon: 'video', label: '视频' },
  { suffix: /^(?:mp3|m4a|aac|wav|flac|ogg|opus|aiff|wma|m4b|alac)$/, group: '音频', icon: 'audio', label: '音频' },
  { suffix: /^(?:zip|rar|7z|tar|gz|bz2|xz|zst|tgz|tbz2|txz)$/, group: '压缩包', icon: 'archive', label: '压缩包' },
  { suffix: /^apk$/, group: '安装包', icon: 'apk', label: 'APK 安装包' },
  { suffix: /^(?:aab|ipa|dmg|pkg|msi|exe|msix|appx|deb|rpm)$/, group: '安装包', icon: 'package', label: '安装包' },
  { suffix: /^(?:json|xml|ya?ml|toml|sql|js|mjs|ts|jsx|tsx|html?|css|py|sh|java|kt|go|rs|c|cpp|h)$/, group: '代码与数据', icon: 'code', label: '代码或数据文件' },
];

let maxFileBytes = Infinity;
let shareOrigin = location.origin;
let uploading = false;
let listRequest;
let toastTimer;
let currentShares = [];
let itemToDelete;
let secureFileSelection = false;
let secureTextSubmission = false;

function activateTab(activeTab) {
  for (const tab of tabs) {
    const selected = tab === activeTab;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    byId(tab.getAttribute('aria-controls')).hidden = !selected;
  }
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => activateTab(tab));
  tab.addEventListener('keydown', (event) => {
    const target = { ArrowLeft: tabs.at(index - 1), ArrowRight: tabs[(index + 1) % tabs.length], Home: tabs[0], End: tabs.at(-1) }[event.key];
    if (!target) return;
    event.preventDefault();
    activateTab(target);
    target.focus();
  });
}

function byteLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${+(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${+(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${+(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function setMessage(element, message, error = false) {
  element.textContent = message;
  element.dataset.error = String(error);
  element.hidden = !message;
}

function setUploadState(active) {
  uploading = active;
  for (const control of [chooseFiles, textContent, submitText, endpointPath, endpointNote, endpointContent, submitEndpoint]) control.disabled = active;
  uploadProgress.hidden = !active;
  if (active) setMessage(uploadMessage, '');
}

function upload(kind, parameters, body, onProgress) {
  const query = new URLSearchParams({ kind, ...parameters });
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', `/api/shares?${query}`);
    request.responseType = 'json';
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.upload.addEventListener('progress', ({ loaded, total }) => {
      onProgress(total ? loaded / total : 0);
    });
    request.upload.addEventListener('load', () => onProgress(1));
    request.addEventListener('load', () => {
      if (request.status === 201) resolve(request.response);
      else reject(new Error(request.response?.error || '上传失败，请重试。'));
    });
    request.addEventListener('error', () => reject(new Error('网络连接中断，请重试。')));
    request.send(body);
  });
}

async function uploadFiles(files, secure = false) {
  if (uploading || !files.length) return;
  setUploadState(true);
  let uploaded = 0;
  const errors = [];
  const passwords = [];
  for (const [index, file] of files.entries()) {
    progressBar.value = index / files.length;
    byId('progress-label').textContent = `正在上传 ${index + 1}/${files.length} · ${file.name}`;
    if (file.size > maxFileBytes) {
      errors.push(`${file.name}：文件太大，无法上传。`);
      continue;
    }
    try {
      const item = await upload('file', { name: file.name, ...(secure && { secure: '1' }) }, file, (fraction) => {
        progressBar.value = (index + fraction) / files.length;
      });
      if (secure) passwords.push(`${item.name} · 安全密码 ${item.password}`);
      uploaded += 1;
    } catch (error) {
      errors.push(`${file.name}：${error.message}`);
    }
  }
  setUploadState(false);
  if (uploaded) void loadShares();
  const messages = uploaded ? [`已上传 ${uploaded} 个文件。`, ...passwords, ...errors] : errors;
  setMessage(uploadMessage, messages.join('\n'), errors.length > 0);
}

function bindSecurePress(button, activate) {
  let press;
  let suppressClick = false;
  button.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    press = { id: event.pointerId, time: event.timeStamp, x: event.clientX, y: event.clientY };
  });
  button.addEventListener('pointermove', (event) => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12) {
      press = undefined;
    }
  });
  for (const type of ['pointercancel', 'pointerleave']) {
    button.addEventListener(type, (event) => {
      if (press?.id === event.pointerId) press = undefined;
    });
  }
  button.addEventListener('contextmenu', (event) => event.preventDefault());
  button.addEventListener('pointerup', (event) => {
    if (press?.id !== event.pointerId) return;
    const secure = event.timeStamp - press.time >= 550;
    press = undefined;
    if (!secure) return;
    suppressClick = true;
    activate(true);
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat) activate(true);
  });
  button.addEventListener('click', (event) => {
    if (suppressClick && event.detail !== 0) {
      suppressClick = false;
      event.preventDefault();
      return;
    }
    if (button.type === 'button') activate(false);
  });
}

bindSecurePress(chooseFiles, (secure) => {
  secureFileSelection = secure;
  fileInput.click();
});
fileInput.addEventListener('change', () => {
  const files = Array.from(fileInput.files);
  const secure = secureFileSelection;
  secureFileSelection = false;
  fileInput.value = '';
  void uploadFiles(files, secure);
});
fileInput.addEventListener('cancel', () => { secureFileSelection = false; });

bindSecurePress(submitText, () => {
  secureTextSubmission = true;
  try {
    textForm.requestSubmit(submitText);
  } finally {
    secureTextSubmission = false;
  }
});

for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (event) => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  });
}
dropZone.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.dataTransfer.dropEffect = uploading ? 'none' : 'copy';
  if (!uploading) dropZone.dataset.dragging = 'true';
});
dropZone.addEventListener('dragleave', (event) => {
  if (!dropZone.contains(event.relatedTarget)) delete dropZone.dataset.dragging;
});
dropZone.addEventListener('drop', (event) => {
  delete dropZone.dataset.dragging;
  void uploadFiles(Array.from(event.dataTransfer.files));
});

for (const form of [textForm, endpointForm]) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (uploading) return;
    const isEndpoint = form === endpointForm;
    const content = isEndpoint ? endpointContent.value : textContent.value;
    if (!isEndpoint && !content.trim()) {
      setMessage(uploadMessage, '请输入要分享的文本。', true);
      textContent.focus();
      return;
    }

    const kind = isEndpoint ? 'endpoint' : 'text';
    const secure = !isEndpoint && secureTextSubmission;
    const parameters = isEndpoint ? { path: endpointPath.value, note: endpointNote.value } : secure ? { secure: '1' } : {};
    setUploadState(true);
    byId('progress-label').textContent = isEndpoint ? '正在分享接口' : '正在分享文本';
    progressBar.value = 0;
    try {
      const body = new TextEncoder().encode(content);
      const item = await upload(kind, parameters, body, (fraction) => { progressBar.value = fraction; });
      form.reset();
      if (secure) setMessage(uploadMessage, `文本已安全分享。安全密码 ${item.password}`);
      else setMessage(uploadMessage, isEndpoint ? '接口已保存，支持 GET 和 POST。' : '文本已分享，可以在列表中预览和复制。');
      void loadShares();
    } catch (error) {
      setMessage(uploadMessage, error.message, true);
    } finally {
      setUploadState(false);
    }
  });
}

function sharePath(item) {
  return item.path || `/${item.kind === 'text' ? 'text' : 'd'}/${encodeURIComponent(item.id)}`;
}

const videoProbe = document.createElement('video');

function videoPreviewPath(item) {
  return item.videoType && videoProbe.canPlayType(item.videoType) ? `/video/${item.id}` : null;
}

function linkFor(item) {
  const path = (!item.secure && videoPreviewPath(item)) || sharePath(item);
  return new URL(path, shareOrigin).href;
}

function shareLabel(item) {
  return item.kind === 'text' ? item.preview || '分享文本' : item.name;
}

function shareLinkLabel(item) {
  if (item.kind === 'endpoint') return '接口地址';
  const preview = item.kind === 'text' || (item.secure && item.imageUrl) || videoPreviewPath(item);
  if (item.secure) return preview ? '安全预览链接' : '安全分享链接';
  return preview ? '预览链接' : '下载链接';
}

async function requestSecureCopy(path, action, password, isCurrent, delay) {
  const textToCopy = (share) => share.content ?? new URL(share.path, shareOrigin).href;
  const modernClipboard = navigator.clipboard?.write && typeof ClipboardItem === 'function';
  let result;
  let copying;
  try {
    if (modernClipboard) {
      const authorization = requestShareAccess(path, action, password);
      const pendingText = authorization.then((verified) => {
        if (!verified || !isCurrent()) throw new Error('复制请求已结束。');
        return textToCopy(verified);
      });
      // Start the write during the gesture and provide the data only after verification.
      copying = copyText(pendingText).catch(() => false);
      result = await authorization;
    } else {
      result = requestShareAccessDuringGesture(path, action, password);
      if (result && isCurrent()) copying = copyText(textToCopy(result));
    }
    return result ? { path: result.path, copied: await copying } : null;
  } finally {
    if (password === undefined && delay) await delay;
  }
}

function bindCopyClicks(button, isText, onClick) {
  let touchStarted = false;
  let lastTapTime = -Infinity;
  let tapCount = 0;
  const doubleTapWindow = 500;

  if (isText) {
    button.classList.add('text-copy-button');
    button.setAttribute('aria-description', '双击复制完整文本');
    button.addEventListener('touchstart', () => { touchStarted = true; }, { passive: true });
    button.addEventListener('touchcancel', () => {
      touchStarted = false;
      lastTapTime = -Infinity;
    });
  }

  button.addEventListener('click', (event) => {
    const isTap = isText && (touchStarted || event.pointerType === 'touch');
    touchStarted = false;
    if (isTap) {
      tapCount = event.timeStamp - lastTapTime <= doubleTapWindow ? tapCount + 1 : 1;
      lastTapTime = event.timeStamp;
    } else {
      lastTapTime = -Infinity;
    }
    onClick(isTap ? tapCount : event.detail, isTap ? doubleTapWindow : 400);
  });
}

function bindCopyButton(button, item, label) {
  const linkLabel = shareLinkLabel(item);
  const isText = item.kind === 'text';
  button.title = isText ? `单击复制${linkLabel}，双击复制文本` : `复制${linkLabel}`;
  button.setAttribute('aria-label', `复制 ${label} 的${linkLabel}`);

  let clickSequence = 0;
  if (item.secure) {
    bindCopyClicks(button, isText, (count, doubleClickWindow) => {
      if (isText && count > 2) return;
      const click = ++clickSequence;
      const isCurrent = () => click === clickSequence && button.isConnected;
      const copyBody = isText && count === 2;
      const delay = isText && count === 1 ? new Promise((resolve) => setTimeout(resolve, doubleClickWindow)) : null;
      verifyItem(item, copyBody ? 'copy-text' : 'link', ({ path, copied }) => {
        if (!isCurrent()) return;
        if (copied) showToast(copyBody ? '文本已复制' : `${linkLabel}已复制`);
        else if (copyBody) location.assign(path);
        else openShareDialog({ ...item, path }, true);
      }, (path, action, password) => requestSecureCopy(path, action, password, isCurrent, delay));
    });
    return;
  }

  let content;
  let contentRequest;
  let pendingLink;
  let notice;

  function loadContent() {
    if (content !== undefined) return Promise.resolve(content);
    contentRequest ??= fetch(`/api/text/${encodeURIComponent(item.id)}`)
      .then((response) => {
        if (!response.ok) throw new Error('无法加载文本。');
        return response.json();
      })
      .then((share) => { content = share.content; return content; })
      .finally(() => { contentRequest = undefined; });
    return contentRequest;
  }

  function prepareContent() {
    void loadContent().catch(() => {});
  }

  if (isText) {
    button.addEventListener('pointerenter', prepareContent);
    button.addEventListener('focus', prepareContent);
    button.addEventListener('touchstart', prepareContent, { passive: true });
    textCopyPreloads.set(button, prepareContent);
    textCopyObserver?.observe(button);
  }

  bindCopyClicks(button, isText, async (count, doubleClickWindow) => {
    const click = ++clickSequence;
    clearTimeout(notice);
    if (isText && count > 1) {
      if (count !== 2) return;
      try {
        const text = pendingLink ? pendingLink.then(() => content ?? loadContent()) : content ?? loadContent();
        if (await copyText(text)) {
          showToast('文本已复制');
          return;
        }
      } catch {
        // The preview is also available when the browser blocks direct copying.
      }
      location.assign(sharePath(item));
      return;
    }

    if (isText) prepareContent();
    const linkWrite = copyText(linkFor(item));
    pendingLink = linkWrite;
    void linkWrite.then(() => { if (pendingLink === linkWrite) pendingLink = undefined; });

    async function reportLinkCopy() {
      const copied = await linkWrite;
      if (click !== clickSequence || !button.isConnected) return;
      if (copied) showToast(`${linkLabel}已复制`);
      else openShareDialog(item, true);
    }

    if (isText && count === 1) notice = setTimeout(reportLinkCopy, doubleClickWindow);
    else await reportLinkCopy();
  });
}

function verifyItem(item, action, onVerified, requestAccess) {
  askForPassword(`/api/shares/${encodeURIComponent(item.id)}`, action, onVerified, requestAccess);
}

function renderShareRow(item, format) {
  const row = byId('share-row').content.cloneNode(true);
  const isText = item.kind === 'text';
  const isEndpoint = item.kind === 'endpoint';
  const iconName = format?.icon ?? item.kind;
  const kindLabel = format?.label ?? (isText ? '文本' : '接口');
  const label = shareLabel(item);
  const action = isEndpoint ? '打开' : '下载';
  const previewPath = item.imageUrl ? `/image/${item.id}` : isText ? sharePath(item) : videoPreviewPath(item);
  const icon = row.querySelector('.file-icon');
  icon.dataset.kind = iconName;
  icon.title = kindLabel;
  icon.querySelector('use').setAttribute('href', `#i-${iconName}`);

  const name = row.querySelector('.file-name');
  if (previewPath) name.href = previewPath;
  name.textContent = label;
  name.title = label;
  if (isEndpoint && item.note) {
    const note = row.querySelector('.file-note');
    note.textContent = item.note;
    note.hidden = false;
  }
  const detail = isEndpoint ? 'GET / POST' : byteLabel(item.size);
  row.querySelector('.file-meta').textContent = `${item.secure ? '安全分享 · ' : ''}${kindLabel} · ${detail} · ${dateFormat.format(new Date(item.createdAt))}`;

  const open = row.querySelector('.download-button');
  open.href = sharePath(item);
  open.title = action;
  open.setAttribute('aria-label', `${action} ${label}`);
  open.hidden = isText;
  if (isEndpoint) {
    open.querySelector('use').setAttribute('href', '#i-endpoint');
    open.querySelector('span').textContent = action;
  } else if (!isText) {
    open.classList.add('secondary', 'icon-button');
    open.querySelector('span').hidden = true;
  }
  bindCopyButton(row.querySelector('.copy-button'), item, label);
  const qr = row.querySelector('.qr-button');
  qr.setAttribute('aria-label', `${label} 的二维码`);
  qr.addEventListener('click', () => {
    if (item.secure) verifyItem(item, 'link', (path) => openShareDialog({ ...item, path }));
    else openShareDialog(item);
  });

  const rowElement = row.querySelector('.share-row');
  if (previewPath) {
    rowElement.classList.add('previewable-share');
    rowElement.addEventListener('click', (event) => {
      if (event.target.closest('.row-actions')) return;
      if (!item.secure && event.target.closest('.file-name')) return;
      event.preventDefault();
      if (item.secure) verifyItem(item, 'preview', (path) => location.assign(path));
      else location.assign(previewPath);
    });
  }

  if (item.secure && !isText) {
    open.addEventListener('click', (event) => {
      event.preventDefault();
      verifyItem(item, 'download', (path) => location.assign(path));
    });
  }
  if (item.imageUrl) {
    rowElement.classList.add('has-image-preview');
    if (!item.secure) {
      icon.classList.add('image-thumbnail');
      const thumbnail = icon.querySelector('img');
      thumbnail.hidden = false;
      thumbnail.addEventListener('load', () => { icon.dataset.loaded = 'true'; }, { once: true });
      thumbnail.src = item.imageUrl;
    }
  }
  const remove = row.querySelector('.delete-button');
  remove.setAttribute('aria-label', `删除 ${label}`);
  remove.addEventListener('click', () => {
    itemToDelete = item;
    byId('delete-item-name').textContent = label;
    setMessage(byId('delete-message'), '');
    deleteDialog.showModal();
  });
  return row;
}

function fileFormat(item) {
  if (item.imageUrl) return { group: '图片', icon: 'image', label: '图片' };
  const suffix = /^.+\.([^.]+)$/u.exec(item.name)?.[1].toLowerCase();
  const format = suffix && fileFormats.find((candidate) => candidate.suffix.test(suffix));
  return format || { group: suffix ? `.${suffix}` : '其他文件', icon: 'file', label: '文件' };
}

function renderShares(items) {
  currentShares = items;
  textCopyObserver?.disconnect();
  const files = new Map();
  const texts = document.createDocumentFragment();
  const endpoints = document.createDocumentFragment();
  for (const item of items) {
    const format = item.kind === 'file' ? fileFormat(item) : null;
    const row = renderShareRow(item, format);
    if (item.kind === 'text') {
      texts.append(row);
    } else if (item.kind === 'endpoint') {
      endpoints.append(row);
    } else {
      const category = format.group;
      if (!files.has(category)) files.set(category, document.createDocumentFragment());
      files.get(category).append(row);
    }
  }

  const fileGroups = document.createDocumentFragment();
  for (const [category, rows] of files) {
    const subgroup = byId('file-share-subgroup').content.cloneNode(true);
    subgroup.querySelector('.share-subgroup-heading').textContent = category;
    const list = subgroup.querySelector('.share-list');
    list.setAttribute('aria-label', category);
    list.append(rows);
    fileGroups.append(subgroup);
  }

  byId('file-share-group').hidden = !fileGroups.childElementCount;
  byId('text-share-group').hidden = !texts.childElementCount;
  byId('endpoint-share-group').hidden = !endpoints.childElementCount;
  byId('file-share-groups').replaceChildren(fileGroups);
  byId('text-shares').replaceChildren(texts);
  byId('endpoint-shares').replaceChildren(endpoints);
  shareList.hidden = items.length === 0;
  byId('share-count').hidden = false;
  byId('share-count').textContent = items.length;
  byId('list-status').hidden = items.length > 0;
  byId('list-title').textContent = '还没有分享';
  const detail = byId('list-detail');
  detail.textContent = '添加的文件、文本和接口会出现在这里。';
  detail.hidden = false;
}

async function loadShares() {
  listRequest?.abort();
  const request = new AbortController();
  listRequest = request;
  refreshButton.setAttribute('aria-busy', 'true');

  try {
    const response = await fetch('/api/shares', { signal: request.signal });
    if (!response.ok) throw new Error('无法加载分享列表。');
    const data = await response.json();
    if (request.signal.aborted) return;
    maxFileBytes = data.maxFileBytes;
    shareOrigin = data.shareOrigin || (localPage ? data.lanOrigin : null) || location.origin;
    byId('server-ip').textContent = data.serverIp || '暂不可用';
    homeQrButton.disabled = false;
    renderShares(data.items);
  } catch (error) {
    if (request.signal.aborted) return;
    byId('server-ip').textContent = '暂不可用';
    homeQrButton.disabled = true;
    byId('list-status').hidden = false;
    byId('list-title').textContent = '分享列表加载失败';
    byId('list-detail').textContent = '请确认服务正在运行，然后点击刷新。';
    byId('list-detail').hidden = false;
  } finally {
    if (listRequest === request) refreshButton.removeAttribute('aria-busy');
  }
}

deleteDialog.addEventListener('cancel', (event) => {
  if (deleteConfirm.disabled) event.preventDefault();
});

deleteConfirm.addEventListener('click', async () => {
  const { id } = itemToDelete;
  deleteConfirm.disabled = true;
  deleteCancel.disabled = true;
  setMessage(byId('delete-message'), '');
  try {
    const response = await fetch(`/api/shares/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!response.ok && response.status !== 404) throw new Error('删除失败');
    deleteDialog.close();
    renderShares(currentShares.filter((item) => item.id !== id));
    refreshButton.focus();
    showToast('分享已删除');
    void loadShares();
  } catch {
    setMessage(byId('delete-message'), '删除失败，请重试。', true);
  } finally {
    deleteConfirm.disabled = false;
    deleteCancel.disabled = false;
  }
});

function showToast(message) {
  clearTimeout(toastTimer);
  byId('toast-message').textContent = message;
  byId('toast').hidden = false;
  toastTimer = setTimeout(() => { byId('toast').hidden = true; }, 2400);
}

function drawQr(value) {
  const qr = window.qrcode(0, 'M');
  qr.addData(value);
  qr.make();
  const count = qr.getModuleCount();
  const border = 4;
  const scale = 8;
  const size = (count + border * 2) * scale;
  qrCanvas.width = size;
  qrCanvas.height = size;
  const ctx = qrCanvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) ctx.fillRect((col + border) * scale, (row + border) * scale, scale, scale);
    }
  }
}

function openShareDialog(item, manualCopy = false) {
  const linkLabel = shareLinkLabel(item);
  const action = videoPreviewPath(item) ? '预览视频' : { endpoint: '打开接口', text: '预览', file: '下载' }[item.kind];
  openLinkDialog({
    url: linkFor(item),
    title: manualCopy ? linkLabel : item.secure ? '扫码打开安全分享' : `扫码${action}`,
    linkLabel,
    name: shareLabel(item),
    instruction: item.secure ? '扫码打开安全分享，输入四位密码后查看或下载。' : `用手机相机扫描二维码${item.kind === 'text' ? '打开文本' : action}。`,
    manualCopy,
  });
}

function openLinkDialog({ url, title, linkLabel, name = '', instruction, manualCopy = false }) {
  dialogUrl.value = url;
  dialogUrl.setAttribute('aria-label', linkLabel);
  qrCanvas.setAttribute('aria-label', `${linkLabel}二维码`);
  byId('dialog-title').textContent = title;
  const filename = byId('dialog-filename');
  filename.textContent = name;
  filename.hidden = !name;
  byId('qr-frame').hidden = manualCopy;
  const hint = byId('dialog-hint');
  hint.hidden = manualCopy;
  hint.textContent = localPage && shareOrigin === location.origin
    ? '当前地址仅供本机访问。请用手机可访问的地址打开网页，再生成二维码。'
    : instruction;
  setMessage(dialogMessage, manualCopy ? '请点击「复制」按钮。' : '', manualCopy);

  if (!manualCopy) {
    qrCanvas.hidden = false;
    byId('qr-error').hidden = true;
    try {
      drawQr(dialogUrl.value);
    } catch {
      qrCanvas.hidden = true;
      byId('qr-error').hidden = false;
      hint.hidden = true;
    }
  }

  dialog.showModal();
  if (manualCopy) {
    dialogUrl.focus();
    dialogUrl.select();
  }
}

homeQrButton.addEventListener('click', () => {
  openLinkDialog({
    url: new URL('/', shareOrigin).href,
    title: '首页二维码',
    linkLabel: '首页地址',
    instruction: '扫描二维码打开 MyShare 首页。',
  });
});

byId('dialog-copy').addEventListener('click', async () => {
  if (await copyText(dialogUrl.value)) setMessage(dialogMessage, '链接已复制。');
  else {
    dialogUrl.focus();
    dialogUrl.select();
    setMessage(dialogMessage, '请手动复制选中的链接。', true);
  }
});

refreshButton.addEventListener('click', () => { void loadShares(); });
void loadShares();
