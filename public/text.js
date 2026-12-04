import { copyText } from './clipboard.js';

const preview = document.getElementById('text-preview');
const status = document.getElementById('text-status');
const copy = document.getElementById('copy-text');
const key = encodeURIComponent(location.pathname.split('/').at(-1));

function showStatus(message, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
  status.hidden = !message;
}

async function loadText() {
  try {
    const response = await fetch(`/api/text/${key}`);
    if (response.status === 404) throw new Error('找不到这条文本分享。');
    if (!response.ok) throw new Error('无法加载文本，请刷新重试。');
    const { content, downloadPath } = await response.json();
    preview.textContent = content;
    preview.hidden = false;
    document.getElementById('download-text').href = downloadPath;
    document.getElementById('text-actions').hidden = false;
    showStatus('');
  } catch (error) {
    showStatus(error instanceof TypeError ? '连接失败，请刷新重试。' : error.message, true);
  }
}

copy.addEventListener('click', async () => {
  if (await copyText(preview.textContent)) {
    showStatus('文本已复制。');
    return;
  }

  preview.focus();
  const range = document.createRange();
  range.selectNodeContents(preview);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  showStatus('请手动复制选中的文本。', true);
});

void loadText();
