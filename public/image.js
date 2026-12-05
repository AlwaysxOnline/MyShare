import { askForPassword } from './password.js';

const id = encodeURIComponent(location.pathname.split('/').at(-1));
const imagePath = `/api/image/${id}`;
const unlockPath = `/api/shares/${id}`;
const image = document.getElementById('preview-image');
const stage = document.getElementById('image-stage');
const download = document.getElementById('image-download');
const resolution = document.getElementById('image-resolution');
const unlock = document.getElementById('unlock-image');
const status = document.getElementById('image-status');

function showStatus(message, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
  status.hidden = !message;
}

image.addEventListener('load', () => {
  stage.hidden = false;
  image.hidden = false;
  resolution.textContent = `分辨率 ${image.naturalWidth} × ${image.naturalHeight} px`;
  resolution.hidden = false;
  showStatus('');
});
image.addEventListener('error', () => showStatus('无法预览这张图片，可以下载原图。', true));
unlock.addEventListener('click', () => askForPassword(unlockPath, 'preview', loadImage));

async function loadImage() {
  try {
    const response = await fetch(imagePath, { method: 'HEAD' });
    if (response.status === 401) {
      unlock.hidden = false;
      showStatus('');
      return;
    }
    if (response.status === 404) throw new Error('找不到这张图片。');
    if (!response.ok) throw new Error('无法加载图片，请刷新重试。');

    const filename = decodeURIComponent(response.headers.get('X-Share-Filename') || '');
    document.getElementById('image-filename').textContent = filename;
    image.alt = filename;
    unlock.hidden = true;
    download.href = `/d/${id}`;
    download.onclick = response.headers.get('X-Share-Protected') === 'true' ? (event) => {
      event.preventDefault();
      askForPassword(unlockPath, 'download', (path) => location.assign(path));
    } : null;
    download.hidden = false;
    showStatus('正在加载图片…');
    image.src = imagePath;
  } catch (error) {
    showStatus(error instanceof TypeError ? '连接失败，请刷新重试。' : error.message, true);
  }
}

void loadImage();
