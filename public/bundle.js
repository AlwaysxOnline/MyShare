import { showPreviewDelete } from './share-delete.js';
import { requestJson } from './upload.js';

const key = encodeURIComponent(location.pathname.split('/').at(-1));
const heading = document.getElementById('bundle-heading');
const download = document.getElementById('bundle-download');
const list = document.getElementById('bundle-files');
const status = document.getElementById('bundle-status');

async function loadBundle() {
  try {
    const { id, name, fileCount, downloadPath, files } = await requestJson(`/api/bundles/${key}`);
    heading.textContent = name;
    showPreviewDelete({ id, name, kind: 'bundle' });
    for (const file of files) {
      const entry = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = file.name;
      const link = document.createElement('a');
      link.className = 'button secondary';
      link.textContent = '下载';
      link.setAttribute('aria-label', `下载 ${file.name}`);
      link.href = file.path;
      entry.append(label, link);
      list.append(entry);
    }
    list.hidden = !files.length;
    download.href = downloadPath;
    download.hidden = !files.length;
    const unavailable = fileCount - files.length;
    status.textContent = files.length ? `${files.length} 个文件${unavailable ? ` · ${unavailable} 个已删除或过期` : ''}` : '这个组合中没有可下载的文件。';
  } catch (error) {
    status.textContent = error instanceof TypeError ? '无法连接到服务器，请刷新后重试。' : error.message;
    status.dataset.error = 'true';
  }
}

void loadBundle();
