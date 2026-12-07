import { bindFileMetadata } from './file-metadata.js';
import { askForPassword } from './password.js';
import { showPreviewDelete } from './share-delete.js';
import { bindShareTags } from './share-tags.js';
import { requestJson } from './upload.js';

const id = encodeURIComponent(location.pathname.split('/').at(-1));
const unlockPath = `/api/shares/${id}`;
const loadTags = bindShareTags(id, unlockPath);
const renderMetadata = bindFileMetadata(id, unlockPath, { image: true });
const image = document.getElementById('preview-image');
const stage = document.getElementById('image-stage');
const download = document.getElementById('image-download');
const fileDetail = document.getElementById('image-file-detail');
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
    const file = await requestJson(`/api/file/${id}`);

    document.getElementById('image-filename').textContent = file.name;
    image.alt = file.name;
    unlock.hidden = true;
    download.href = file.downloadPath;
    download.onclick = file.secure ? (event) => {
      event.preventDefault();
      askForPassword(unlockPath, 'download', (path) => location.assign(path));
    } : null;
    download.hidden = false;
    showPreviewDelete({ id, name: file.name });
    fileDetail.href = `/file/${id}`;
    fileDetail.hidden = false;
    showStatus('正在加载图片…');
    image.src = file.imageUrl;
    renderMetadata(file);
    void loadTags();
  } catch (error) {
    if (error.status === 401) {
      unlock.hidden = false;
      fileDetail.hidden = true;
      showStatus('');
    } else {
      showStatus(error instanceof TypeError ? '连接失败，请刷新重试。' : error.message, true);
    }
  }
}

void loadImage();
