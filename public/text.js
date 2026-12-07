import { copyText } from './clipboard.js';
import { askForPassword } from './password.js';
import { showPreviewDelete } from './share-delete.js';
import { bindShareTags } from './share-tags.js';
import { bindTextLinkCards } from './text-link-cards.js';
import { findTextLinks } from './text-links.js';

const preview = document.getElementById('text-preview');
const status = document.getElementById('text-status');
const copy = document.getElementById('copy-text');
const unlock = document.getElementById('unlock-text');
const download = document.getElementById('download-text');
const key = encodeURIComponent(location.pathname.split('/').at(-1));

const unlockPath = `/api/shares/${key}`;
const loadTags = bindShareTags(key, unlockPath);
const renderLinkCards = bindTextLinkCards(key);
unlock.addEventListener('click', () => askForPassword(unlockPath, 'preview', loadText));

function showStatus(message, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
  status.hidden = !message;
}

function selectPreview() {
  preview.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(preview);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function renderText(content) {
  const links = findTextLinks(content);
  const fragment = document.createDocumentFragment();
  let position = 0;
  for (const link of links) {
    fragment.append(content.slice(position, link.start));
    const anchor = document.createElement('a');
    anchor.href = link.url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = link.label;
    fragment.append(anchor);
    position = link.end;
  }
  fragment.append(content.slice(position));
  preview.replaceChildren(fragment);
  renderLinkCards(links);
}

async function loadText() {
  try {
    const response = await fetch(`/api/text/${key}`);
    if (response.status === 401) {
      unlock.hidden = false;
      showStatus('');
      return;
    }
    if (response.status === 404) throw new Error('找不到这条文本分享。');
    if (!response.ok) throw new Error('无法加载文本，请刷新重试。');
    const { id, name, content, downloadPath, secure } = await response.json();
    renderText(content);
    preview.hidden = false;
    unlock.hidden = true;
    download.href = downloadPath;
    download.onclick = secure ? (event) => {
      event.preventDefault();
      askForPassword(unlockPath, 'download', (path) => location.assign(path));
    } : null;
    document.getElementById('text-actions').hidden = false;
    showPreviewDelete({ id, name });
    void loadTags();
    showStatus('');
    selectPreview();
  } catch (error) {
    showStatus(error instanceof TypeError ? '连接失败，请刷新重试。' : error.message, true);
  }
}

copy.addEventListener('click', async () => {
  if (await copyText(preview.textContent)) {
    showStatus('文本已复制。');
    return;
  }

  selectPreview();
  showStatus('请手动复制选中的文本。', true);
});

void loadText();
