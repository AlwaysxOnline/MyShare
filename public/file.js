import { bindFileMetadata } from './file-metadata.js';
import { askForPassword } from './password.js';
import { showPreviewDelete } from './share-delete.js';
import { bindShareTags } from './share-tags.js';
import { requestJson } from './upload.js';

const byId = (id) => document.getElementById(id);
const key = encodeURIComponent(location.pathname.split('/').at(-1));
const filePath = `/api/file/${key}`;
const unlockPath = `/api/shares/${key}`;
const loadTags = bindShareTags(key, unlockPath);
const renderMetadata = bindFileMetadata(key, unlockPath);
const download = byId('file-download');
const unlock = byId('unlock-file');
const status = byId('file-status');

function showStatus(message, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
  status.hidden = !message;
}

const previewStatus = byId('file-content-status');
const previewTitles = { text: '文本预览', json: 'JSON 预览', markdown: 'Markdown 预览', archive: '压缩包前两级目录' };

function showPreviewStatus(message, error = false) {
  previewStatus.textContent = message;
  previewStatus.dataset.error = String(error);
  previewStatus.hidden = !message;
}

function archiveEntry(entry) {
  const item = document.createElement('li');
  const row = document.createElement('div');
  const name = document.createElement('span');
  const type = document.createElement('span');
  row.className = 'archive-entry-row';
  name.textContent = entry.name;
  type.className = 'archive-entry-type';
  type.textContent = entry.directory ? '文件夹' : '文件';
  row.append(name, type);
  item.append(row);
  if (entry.children?.length) {
    const children = document.createElement('ul');
    children.className = 'archive-entry-children';
    children.append(...entry.children.map(archiveEntry));
    item.append(children);
  }
  return item;
}

function renderArchive(entries) {
  const list = byId('file-preview-archive');
  list.replaceChildren(...entries.map(archiveEntry));
  list.hidden = !entries.length;
}

async function loadPreview(kind) {
  const title = byId('file-content-title');
  title.textContent = previewTitles[kind];
  byId('file-content').hidden = false;
  showPreviewStatus('正在加载预览…');
  try {
    const preview = await requestJson(`${filePath}/preview`);
    title.textContent = previewTitles[preview.kind];
    showPreviewStatus('');
    if (preview.kind === 'archive') {
      renderArchive(preview.entries);
      if (preview.truncated) showPreviewStatus('目录较大，仅显示部分条目。');
      else if (!preview.entries.length) showPreviewStatus('压缩包没有可显示的条目。');
      return;
    }

    if (preview.kind === 'markdown') {
      const node = byId('file-preview-markdown');
      // This HTML is rendered on the server with Markdown HTML and embedded images disabled.
      node.innerHTML = preview.html;
      node.hidden = !preview.html;
      if (!preview.html) showPreviewStatus('文件为空。');
    } else {
      const text = byId('file-preview-text');
      text.textContent = preview.content;
      text.hidden = !preview.content;
      if (preview.invalidJson) showPreviewStatus('JSON 格式无效，已显示原文。');
      else if (!preview.content) showPreviewStatus('文件为空。');
    }
    if (preview.truncated) showPreviewStatus('仅预览前 512 KB，可以下载查看完整内容。');
  } catch (error) {
    if (error.status === 401) unlock.hidden = false;
    showPreviewStatus(error instanceof TypeError ? '连接失败，请刷新重试。' : error.message, true);
  }
}

async function loadFile() {
  try {
    const file = await requestJson(filePath);

    download.href = file.downloadPath;
    download.onclick = file.secure ? (event) => {
      event.preventDefault();
      void askForPassword(unlockPath, 'download', (path) => location.assign(path));
    } : null;
    download.hidden = false;
    showPreviewDelete({ id: key, name: file.name });
    unlock.hidden = true;
    showStatus('');
    if (file.previewKind) void loadPreview(file.previewKind);
    renderMetadata(file);
    void loadTags();
  } catch (error) {
    if (error.status === 401) {
      unlock.hidden = false;
      showStatus('');
    } else {
      showStatus(error instanceof TypeError ? '连接失败，请刷新重试。' : error.message, true);
    }
  }
}

unlock.addEventListener('click', () => askForPassword(unlockPath, 'preview', loadFile));
void loadFile();
