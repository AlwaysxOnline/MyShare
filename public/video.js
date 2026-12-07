import { askForPassword } from './password.js';
import { showPreviewDelete } from './share-delete.js';
import { bindShareTags } from './share-tags.js';

const id = encodeURIComponent(location.pathname.split('/').at(-1));
const videoPath = `/api/video/${id}`;
const unlockPath = `/api/shares/${id}`;
const loadTags = bindShareTags(id, unlockPath);
const video = document.getElementById('video-preview');
const download = document.getElementById('video-download');
const remove = document.getElementById('delete-share');
const fileDetail = document.getElementById('video-file-detail');
const unlock = document.getElementById('unlock-video');
const status = document.getElementById('video-status');
let protectedVideo = false;
let resumeAt = 0;

function showStatus(message, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
  status.hidden = !message;
}

function showUnlock() {
  video.hidden = true;
  unlock.hidden = false;
  fileDetail.hidden = true;
  remove.hidden = true;
  showStatus('');
}

async function loadVideo() {
  try {
    const response = await fetch(videoPath, { method: 'HEAD' });
    if (response.status === 401) {
      showUnlock();
      return;
    }
    if (!response.ok) throw new Error('无法加载视频，请刷新重试。');

    const name = decodeURIComponent(response.headers.get('X-Share-Filename') || '');
    document.getElementById('video-filename').textContent = name;
    protectedVideo = response.headers.get('X-Share-Protected') === 'true';
    download.href = `/d/${id}`;
    download.onclick = protectedVideo ? (event) => {
      event.preventDefault();
      askForPassword(unlockPath, 'download', (path) => location.assign(path));
    } : null;
    download.hidden = false;
    showPreviewDelete({ id, name });
    fileDetail.href = `/file/${id}`;
    fileDetail.hidden = false;
    unlock.hidden = true;
    void loadTags();

    if (!video.canPlayType(response.headers.get('Content-Type') || '')) {
      showStatus('当前浏览器无法播放这种视频格式，可以下载后观看。', true);
      return;
    }
    showStatus('正在加载视频…');
    video.hidden = false;
    video.src = videoPath;
  } catch (error) {
    showStatus(error instanceof TypeError ? '连接失败，请刷新重试。' : error.message, true);
  }
}

unlock.addEventListener('click', () => askForPassword(unlockPath, 'preview', loadVideo));
video.addEventListener('loadedmetadata', () => {
  if (resumeAt > 0 && resumeAt < video.duration) video.currentTime = resumeAt;
  resumeAt = 0;
  showStatus('');
});
video.addEventListener('error', async () => {
  if (protectedVideo) {
    try {
      const response = await fetch(videoPath, { method: 'HEAD' });
      if (response.status === 401) {
        resumeAt = video.currentTime;
        showUnlock();
        return;
      }
    } catch {
      // The download action remains available if the playback request failed.
    }
  }
  video.hidden = true;
  showStatus('当前浏览器无法播放此视频，可以下载后观看。', true);
});

void loadVideo();
