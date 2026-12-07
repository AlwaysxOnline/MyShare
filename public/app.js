import { copyText } from './clipboard.js';
import { byteLabel, fileFormat } from './file-formats.js';
import { askForPassword, createPasswordDigits, requestShareAccess, requestShareAccessDuringGesture } from './password.js';
import { openDeleteShare } from './share-delete.js';
import { requestJson, uploadFile, UploadPausedError } from './upload.js';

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
const shareTtl = byId('share-ttl');
const resumeUpload = byId('resume-upload');
const shareList = byId('share-list');
const searchForm = byId('share-search-form');
const searchInput = byId('share-search');
const clearSearchButton = byId('clear-search');
const paginationNav = byId('share-pagination');
const previousPage = byId('previous-page');
const nextPage = byId('next-page');
const refreshButton = byId('refresh');
const bundleToggle = byId('toggle-bundle');
const bundleDialog = byId('bundle-dialog');
const bundleForm = byId('bundle-form');
const bundleSave = byId('bundle-save');
const bundleTtl = byId('bundle-ttl');
const endpointEditDialog = byId('endpoint-edit-dialog');
const endpointEditForm = byId('endpoint-edit-form');
const endpointEditSave = byId('endpoint-edit-save');
const homeQrButton = byId('home-qr');
const dialog = byId('share-dialog');
const dialogUrl = byId('dialog-url');
const dialogMessage = byId('dialog-message');
const qrCanvas = byId('qr-canvas');
const secureShareDialog = byId('secure-share-dialog');
const secureShareForm = byId('secure-share-form');
const secureShareConfirm = byId('secure-share-confirm');
const secureShareDigits = createPasswordDigits(secureShareForm.querySelector('.password-digits'), {
  masked: false,
  onChange: () => { secureShareConfirm.disabled = secureShareDigits.value.length !== 4; },
});
const expiryOptions = byId('expiry-options');
for (const picker of [shareTtl, bundleTtl]) picker.append(expiryOptions.content.cloneNode(true));
const defaultShareTtl = shareTtl.querySelector('input[checked]');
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

let maxFileBytes = Infinity;
let uploadChunkBytes = 16 * 1024 ** 2;
let serverClockOffset = 0;
let shareOrigin = location.origin;
let uploading = false;
let listRequest;
let toastTimer;
let currentShares = [];
let sharePage = { page: 1, totalPages: 1, total: 0, bundleEligibleCount: 0, query: '' };
let searchTimer;
let secureShareAction;
let secureFilePassword;
let secureTextPassword;
let pendingFileBatch;
let editingEndpoint;
let expiryTimer;
let selectingBundle = false;
const selectedFiles = new Set();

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

function setMessage(element, message, error = false) {
  element.textContent = message;
  element.dataset.error = String(error);
  element.hidden = !message;
}

function setUploadState(active) {
  uploading = active;
  for (const control of [chooseFiles, textContent, submitText, endpointPath, endpointNote, endpointContent, submitEndpoint, shareTtl, resumeUpload]) control.disabled = active;
  uploadProgress.hidden = !active;
  if (active) setMessage(uploadMessage, '');
}

function upload(kind, parameters, body, onProgress, password) {
  const query = new URLSearchParams({ kind, ...parameters });
  if (password) query.set('secure', '1');
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', `/api/shares?${query}`);
    request.responseType = 'json';
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    if (password) request.setRequestHeader('X-Share-Password', password);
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

async function uploadFiles(files, password, ttl = shareTtl.querySelector('input:checked').value) {
  if (uploading || !files.length) return;
  pendingFileBatch = undefined;
  resumeUpload.hidden = true;
  setUploadState(true);
  let uploaded = 0;
  let alreadyComplete = 0;
  const errors = [];
  for (const [index, file] of files.entries()) {
    progressBar.value = index / files.length;
    byId('progress-label').textContent = `正在上传 ${index + 1}/${files.length} · ${file.name}`;
    if (file.size > maxFileBytes) {
      errors.push(`${file.name}：文件太大，无法上传。`);
      continue;
    }
    try {
      const item = await uploadFile(file, {
        password, ttl, chunkBytes: uploadChunkBytes,
        onProgress: (fraction) => { progressBar.value = (index + fraction) / files.length; },
      });
      if (item.alreadyComplete) alreadyComplete += 1;
      else uploaded += 1;
    } catch (error) {
      errors.push(`${file.name}：${error.message}`);
      if (error instanceof UploadPausedError) {
        pendingFileBatch = { files: files.slice(index), password, ttl };
        resumeUpload.hidden = false;
        break;
      }
    }
  }
  setUploadState(false);
  if (uploaded || alreadyComplete) void loadShares(1);
  const messages = [...errors];
  if (alreadyComplete) messages.unshift(`已确认 ${alreadyComplete} 个文件上传完成。`);
  if (uploaded && password) messages.unshift(`安全密码 ${password}`);
  if (uploaded) messages.unshift(`已上传 ${uploaded} 个文件。`);
  if (!pendingFileBatch && (uploaded || alreadyComplete)) defaultShareTtl.checked = true;
  setMessage(uploadMessage, messages.join('\n'), errors.length > 0);
}

resumeUpload.addEventListener('click', () => {
  if (!pendingFileBatch) return;
  const { files, password, ttl } = pendingFileBatch;
  void uploadFiles(files, password, ttl);
});

function openSecureShare(activate) {
  if (uploading || secureShareDialog.open) return;
  secureShareDigits.setValue('');
  secureShareAction = activate;
  secureShareDialog.showModal();
  secureShareDigits.focus();
}

byId('secure-share-random').addEventListener('click', () => {
  const random = new Uint32Array(1);
  // Reject the partial range so each four-digit password is equally likely.
  do {
    crypto.getRandomValues(random);
  } while (random[0] >= 2 ** 32 - (2 ** 32 % 10_000));
  secureShareDigits.setValue(String(random[0] % 10_000).padStart(4, '0'));
});
byId('secure-share-cancel').addEventListener('click', () => secureShareDialog.close());
secureShareDialog.addEventListener('close', () => {
  if (secureShareDialog.open) return;
  secureShareDigits.setValue('');
  secureShareAction = undefined;
});
secureShareForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const password = secureShareDigits.value;
  const activate = secureShareAction;
  if (!activate || password.length !== 4) return;
  secureShareDialog.close();
  activate(password);
});

function bindSecureClick(button, activate) {
  // A single click must wait briefly so a second tap can take over on touchscreens.
  const doubleClickDelay = 450;
  let timer;
  const clearPendingClick = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !event.shiftKey) return;
    event.preventDefault();
    if (event.repeat) return;
    clearPendingClick();
    openSecureShare(activate);
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    if (event.detail === 0 && !event.pointerType) {
      clearPendingClick();
      activate();
    } else if (timer !== undefined) {
      clearPendingClick();
      openSecureShare(activate);
    } else {
      timer = setTimeout(() => {
        timer = undefined;
        if (!button.disabled && !secureShareDialog.open) activate();
      }, doubleClickDelay);
    }
  });
}

bindSecureClick(chooseFiles, (password) => {
  secureFilePassword = password;
  fileInput.click();
});
fileInput.addEventListener('change', () => {
  const files = Array.from(fileInput.files);
  const password = secureFilePassword;
  secureFilePassword = undefined;
  fileInput.value = '';
  void uploadFiles(files, password);
});
fileInput.addEventListener('cancel', () => { secureFilePassword = undefined; });

bindSecureClick(submitText, (password) => {
  secureTextPassword = password;
  try {
    textForm.requestSubmit(submitText);
  } finally {
    secureTextPassword = undefined;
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
    const password = isEndpoint ? undefined : secureTextPassword;
    const parameters = { ttl: shareTtl.querySelector('input:checked').value, ...(isEndpoint && { path: endpointPath.value, note: endpointNote.value }) };
    setUploadState(true);
    byId('progress-label').textContent = isEndpoint ? '正在分享接口' : '正在分享文本';
    progressBar.value = 0;
    try {
      const body = new TextEncoder().encode(content);
      await upload(kind, parameters, body, (fraction) => { progressBar.value = fraction; }, password);
      form.reset();
      defaultShareTtl.checked = true;
      if (password) setMessage(uploadMessage, `文本已安全分享。安全密码 ${password}`);
      else setMessage(uploadMessage, isEndpoint ? '接口已保存，支持 GET 和 POST。' : '文本已分享，可以在列表中预览和复制。');
      void loadShares(1);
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
  if (item.kind === 'bundle') return '组合链接';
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

function hasExpired(item) {
  return item.expiresAt && Date.parse(item.expiresAt) <= Date.now() + serverClockOffset;
}

function canBundle(item) {
  return item.kind === 'file' && !item.secure && !hasExpired(item);
}

async function editEndpoint(item) {
  const edit = { id: item.id, ready: false, saving: false };
  editingEndpoint = edit;
  endpointEditForm.reset();
  const note = byId('endpoint-edit-note');
  const content = byId('endpoint-edit-content');
  const message = byId('endpoint-edit-message');
  note.disabled = content.disabled = endpointEditSave.disabled = true;
  byId('endpoint-edit-path').textContent = item.path;
  setMessage(message, '正在加载接口…');
  endpointEditDialog.showModal();
  try {
    const response = await fetch(`/api/shares/${item.id}`);
    if (!response.ok) throw new Error((await response.json()).error);
    const draft = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
    if (editingEndpoint !== edit || !endpointEditDialog.open) return;
    note.value = decodeURIComponent(response.headers.get('X-Share-Note') || '');
    content.value = draft;
    note.disabled = content.disabled = endpointEditSave.disabled = false;
    edit.ready = true;
    setMessage(message, '');
    content.focus();
  } catch (error) {
    if (editingEndpoint === edit) setMessage(message, error.message, true);
  }
}

byId('endpoint-edit-cancel').addEventListener('click', () => endpointEditDialog.close());
endpointEditDialog.addEventListener('close', () => { if (!endpointEditDialog.open) editingEndpoint = undefined; });
endpointEditDialog.addEventListener('cancel', (event) => { if (editingEndpoint?.saving) event.preventDefault(); });
endpointEditForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const edit = editingEndpoint;
  if (!edit?.ready || edit.saving) return;
  const note = byId('endpoint-edit-note');
  const content = byId('endpoint-edit-content');
  const cancel = byId('endpoint-edit-cancel');
  const message = byId('endpoint-edit-message');
  edit.saving = true;
  note.readOnly = content.readOnly = endpointEditSave.disabled = cancel.disabled = true;
  setMessage(message, '');
  try {
    const query = new URLSearchParams({ note: note.value });
    const item = await requestJson(`/api/shares/${edit.id}?${query}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' },
      body: new TextEncoder().encode(content.value),
    });
    endpointEditDialog.close();
    renderShares(currentShares.map((entry) => entry.id === item.id ? item : entry));
    refreshButton.focus();
    showToast('接口已保存');
    if (searchInput.value.trim()) void loadShares();
  } catch (error) {
    setMessage(message, error.message, true);
  } finally {
    edit.saving = false;
    note.readOnly = content.readOnly = endpointEditSave.disabled = cancel.disabled = false;
  }
});

function updateBundleSelection() {
  byId('bundle-selection-count').textContent = selectedFiles.size ? `已选 ${selectedFiles.size} 个文件` : '选择要组合的公开文件';
  byId('create-bundle').disabled = selectedFiles.size < 2;
}

bundleToggle.addEventListener('click', () => {
  selectingBundle = !selectingBundle;
  selectedFiles.clear();
  renderShares(currentShares);
});
byId('create-bundle').addEventListener('click', () => {
  bundleForm.reset();
  setMessage(byId('bundle-message'), '');
  bundleDialog.showModal();
});
byId('bundle-cancel').addEventListener('click', () => bundleDialog.close());
bundleDialog.addEventListener('cancel', (event) => { if (bundleSave.disabled) event.preventDefault(); });
bundleForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (bundleSave.disabled) return;
  const name = byId('bundle-name');
  const cancel = byId('bundle-cancel');
  const message = byId('bundle-message');
  const query = new URLSearchParams({ ttl: bundleTtl.querySelector('input:checked').value });
  name.readOnly = bundleTtl.disabled = cancel.disabled = bundleSave.disabled = true;
  setMessage(message, '');
  try {
    const item = await requestJson(`/api/bundles?${query}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.value, fileIds: [...selectedFiles] }),
    });
    selectingBundle = false;
    selectedFiles.clear();
    bundleDialog.close();
    openShareDialog(item);
    void loadShares(1);
  } catch (error) {
    setMessage(message, error.message, true);
  } finally {
    name.readOnly = bundleTtl.disabled = cancel.disabled = bundleSave.disabled = false;
  }
});

function renderShareRow(item, format) {
  const row = byId('share-row').content.cloneNode(true);
  const isText = item.kind === 'text';
  const isEndpoint = item.kind === 'endpoint';
  const isBundle = item.kind === 'bundle';
  const expired = hasExpired(item);
  const iconName = format?.icon ?? (isBundle ? 'archive' : item.kind);
  const kindLabel = format?.label ?? (isText ? '文本' : isBundle ? '组合' : '接口');
  const label = shareLabel(item);
  const action = isEndpoint || isBundle ? '打开' : '下载';
  let previewPath;
  if (item.kind === 'file') {
    previewPath = item.imageUrl ? `/image/${item.id}` : videoPreviewPath(item) ?? `/file/${item.id}`;
  } else if (isText || isBundle) {
    previewPath = sharePath(item);
  }
  const icon = row.querySelector('.file-icon');
  icon.dataset.kind = iconName;
  icon.title = kindLabel;
  icon.querySelector('use').setAttribute('href', `#i-${iconName}`);

  const name = row.querySelector('.file-name');
  if (previewPath && !expired) name.href = previewPath;
  name.textContent = label;
  name.title = label;
  if (isEndpoint && item.note) {
    const note = row.querySelector('.file-note');
    note.textContent = item.note;
    note.hidden = false;
  }
  const detail = isEndpoint ? 'GET / POST' : isBundle ? `${item.fileCount} 个文件` : byteLabel(item.size);
  row.querySelector('.file-summary').textContent = `${item.secure ? '安全分享 · ' : ''}${kindLabel} · ${detail}`;
  const created = row.querySelector('.file-created');
  created.dateTime = item.createdAt;
  created.textContent = dateFormat.format(new Date(item.createdAt));
  if (item.expiresAt) {
    const expiry = row.querySelector('.file-expiry');
    const time = expiry.querySelector('time');
    time.dateTime = item.expiresAt;
    time.textContent = expired ? '已过期' : `${dateFormat.format(new Date(item.expiresAt))} 到期`;
    expiry.hidden = false;
  }

  if (selectingBundle && canBundle(item)) {
    const checkbox = row.querySelector('.bundle-checkbox');
    checkbox.hidden = false;
    checkbox.checked = selectedFiles.has(item.id);
    checkbox.setAttribute('aria-label', `选择 ${label}`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked && selectedFiles.size === 100) {
        checkbox.checked = false;
        showToast('一个组合最多选择 100 个文件');
      } else if (checkbox.checked) selectedFiles.add(item.id);
      else selectedFiles.delete(item.id);
      updateBundleSelection();
    });
  }

  const open = row.querySelector('.download-button');
  open.href = sharePath(item);
  open.title = action;
  open.setAttribute('aria-label', `${action} ${label}`);
  open.hidden = isText || expired;
  if (isEndpoint || isBundle) {
    open.querySelector('use').setAttribute('href', isEndpoint ? '#i-endpoint' : '#i-archive');
  }
  const edit = row.querySelector('.endpoint-edit-button');
  if (isEndpoint && !expired) {
    edit.hidden = false;
    edit.setAttribute('aria-label', `编辑接口 ${label}`);
    edit.addEventListener('click', () => void editEndpoint(item));
  }
  const copy = row.querySelector('.copy-button');
  copy.hidden = expired;
  if (!expired) bindCopyButton(copy, item, label);
  const qr = row.querySelector('.qr-button');
  qr.hidden = expired;
  qr.setAttribute('aria-label', `${label} 的二维码`);
  qr.addEventListener('click', () => {
    if (item.secure) verifyItem(item, 'link', (path) => openShareDialog({ ...item, path }));
    else openShareDialog(item);
  });

  const rowElement = row.querySelector('.share-row');
  if (previewPath && !expired) {
    rowElement.classList.add('previewable-share');
    rowElement.addEventListener('click', (event) => {
      if (event.target.closest('.row-actions, .bundle-checkbox')) return;
      if (!item.secure && event.target.closest('.file-name')) return;
      event.preventDefault();
      if (item.secure) verifyItem(item, 'preview', () => location.assign(previewPath));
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
    if (!item.secure && !expired) {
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
    openDeleteShare({ id: item.id, name: label, kind: item.kind }, (id) => {
      selectedFiles.delete(id);
      refreshButton.focus();
      showToast('分享已删除');
      void loadShares();
    });
  });
  return row;
}

function renderShares(items) {
  currentShares = items;
  clearTimeout(expiryTimer);
  const now = Date.now() + serverClockOffset;
  let nextExpiry = Infinity;
  for (const item of items) {
    if (!canBundle(item)) selectedFiles.delete(item.id);
    const deadline = Date.parse(item.expiresAt);
    if (deadline > now) nextExpiry = Math.min(nextExpiry, deadline);
  }
  if (nextExpiry < Infinity) expiryTimer = setTimeout(() => {
    renderShares(currentShares);
    void loadShares();
  }, nextExpiry - now);
  if (sharePage.bundleEligibleCount < 2) selectingBundle = false;
  if (!selectingBundle) selectedFiles.clear();
  bundleToggle.hidden = sharePage.bundleEligibleCount < 2;
  bundleToggle.textContent = selectingBundle ? '取消组合' : '组合分享';
  bundleToggle.setAttribute('aria-pressed', String(selectingBundle));
  byId('bundle-selection').hidden = !selectingBundle;
  updateBundleSelection();
  textCopyObserver?.disconnect();
  const files = new Map();
  const texts = document.createDocumentFragment();
  const endpoints = document.createDocumentFragment();
  const bundles = document.createDocumentFragment();
  for (const item of items) {
    const format = item.kind === 'file' ? fileFormat(item) : null;
    const row = renderShareRow(item, format);
    if (item.kind === 'text') {
      texts.append(row);
    } else if (item.kind === 'endpoint') {
      endpoints.append(row);
    } else if (item.kind === 'bundle') {
      bundles.append(row);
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
  byId('bundle-share-group').hidden = !bundles.childElementCount;
  byId('file-share-groups').replaceChildren(fileGroups);
  byId('text-shares').replaceChildren(texts);
  byId('endpoint-shares').replaceChildren(endpoints);
  byId('bundle-shares').replaceChildren(bundles);
  shareList.hidden = items.length === 0;
  const count = byId('share-count');
  count.hidden = false;
  count.textContent = sharePage.total;
  count.setAttribute('aria-label', sharePage.query ? `${sharePage.total} 条搜索结果` : `${sharePage.total} 条分享`);
  byId('list-status').hidden = items.length > 0;
  byId('list-title').textContent = sharePage.query ? '没有找到匹配的分享' : '还没有分享';
  const detail = byId('list-detail');
  detail.textContent = '添加的文件、文本和接口会出现在这里。';
  detail.hidden = Boolean(sharePage.query);
  paginationNav.hidden = sharePage.totalPages <= 1;
  previousPage.disabled = sharePage.page <= 1;
  nextPage.disabled = sharePage.page >= sharePage.totalPages;
  byId('page-indicator').textContent = `第 ${sharePage.page} / ${sharePage.totalPages} 页`;
}

async function loadShares(requestedPage = sharePage.page, focusList = false) {
  clearTimeout(searchTimer);
  listRequest?.abort();
  const request = new AbortController();
  listRequest = request;
  refreshButton.setAttribute('aria-busy', 'true');
  const query = searchInput.value.trim();
  clearSearchButton.hidden = !searchInput.value;

  try {
    const page = query === sharePage.query ? requestedPage : 1;
    const params = new URLSearchParams({ page: String(page) });
    if (query) params.set('q', query);
    const response = await fetch(`/api/shares?${params}`, { signal: request.signal });
    if (!response.ok) throw new Error('无法加载分享列表。');
    const data = await response.json();
    if (request.signal.aborted) return;
    maxFileBytes = data.maxFileBytes;
    uploadChunkBytes = data.uploadChunkBytes ?? uploadChunkBytes;
    serverClockOffset = Number.isFinite(data.serverTime) ? data.serverTime - Date.now() : 0;
    shareOrigin = data.shareOrigin || (localPage ? data.lanOrigin : null) || location.origin;
    byId('server-ip').textContent = data.serverIp || '暂不可用';
    homeQrButton.disabled = false;
    sharePage = { page: data.page, totalPages: data.totalPages, total: data.total, bundleEligibleCount: data.bundleEligibleCount, query };
    renderShares(data.items);
    if (focusList) byId('library-heading').focus();
  } catch (error) {
    if (request.signal.aborted) return;
    byId('server-ip').textContent = '暂不可用';
    homeQrButton.disabled = true;
    byId('list-status').hidden = false;
    byId('list-title').textContent = query ? '搜索失败' : '分享列表加载失败';
    byId('list-detail').textContent = '请确认服务正在运行，然后点击刷新。';
    byId('list-detail').hidden = false;
  } finally {
    if (listRequest === request) refreshButton.removeAttribute('aria-busy');
  }
}

function queueSearch() {
  clearSearchButton.hidden = !searchInput.value;
  clearTimeout(searchTimer);
  listRequest?.abort();
  searchTimer = setTimeout(() => void loadShares(1), 180);
}

function clearSearch() {
  searchInput.value = '';
  queueSearch();
  searchInput.focus();
}

searchInput.addEventListener('input', (event) => { if (!event.isComposing) queueSearch(); });
searchInput.addEventListener('compositionend', queueSearch);
searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing && searchInput.value) {
    event.preventDefault();
    clearSearch();
  }
});
clearSearchButton.addEventListener('click', clearSearch);
searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void loadShares(1);
});
previousPage.addEventListener('click', () => { void loadShares(sharePage.page - 1, true); });
nextPage.addEventListener('click', () => { void loadShares(sharePage.page + 1, true); });
window.addEventListener('pageshow', (event) => { if (event.persisted) void loadShares(); });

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
  const action = videoPreviewPath(item) ? '预览视频' : { endpoint: '打开接口', text: '预览', file: '下载', bundle: '打开组合' }[item.kind];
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
