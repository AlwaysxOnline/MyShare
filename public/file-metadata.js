import { copyText } from './clipboard.js';
import { byteLabel, fileExtension, fileFormat } from './file-formats.js';
import { askForPassword } from './password.js';
import { requestJson } from './upload.js';

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });
const numberFormat = new Intl.NumberFormat('zh-CN');

export function bindFileMetadata(key, unlockPath, { image = false } = {}) {
  const section = document.getElementById('file-metadata');
  section.innerHTML = `
    <dl class="file-metadata">
      ${image ? '' : '<dt>文件名</dt><dd id="file-detail-name"></dd>'}
      <dt>${image ? '图片格式' : '文件类型'}</dt><dd id="file-detail-type"></dd>
      <dt>文件大小</dt><dd id="file-detail-size"></dd>
      <dt>上传时间</dt><dd><time id="file-detail-created"></time></dd>
      <dt>有效期</dt><dd id="file-detail-expiry"></dd>
      <dt>访问方式</dt><dd id="file-detail-access"></dd>
      <dt>MD5</dt>
      <dd class="file-md5">
        <code id="file-md5-value" aria-live="polite">正在计算…</code>
        <button id="file-md5-action" class="button secondary" type="button" hidden>复制 MD5</button>
      </dd>
    </dl>
    <p class="upload-message" role="status" hidden></p>`;

  const byId = (id) => document.getElementById(id);
  const digest = byId('file-md5-value');
  const digestAction = byId('file-md5-action');
  const status = section.querySelector('[role="status"]');
  let md5;
  let digestNeedsPassword = false;

  function showStatus(message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
    status.hidden = !message;
  }

  async function loadMd5() {
    md5 = undefined;
    digestNeedsPassword = false;
    digest.textContent = '正在计算…';
    digestAction.hidden = true;
    showStatus('');
    try {
      ({ md5 } = await requestJson(`/api/file/${key}/md5`));
      digest.textContent = md5;
      digestAction.textContent = '复制 MD5';
    } catch (error) {
      digestNeedsPassword = error.status === 401;
      digest.textContent = digestNeedsPassword ? '请重新验证安全密码。' : error.status === 410 ? error.message : '无法读取 MD5。';
      if (error.status === 404 || error.status === 410) return;
      digestAction.textContent = digestNeedsPassword ? '输入密码' : '重试';
    }
    digestAction.hidden = false;
  }

  digestAction.addEventListener('click', async () => {
    if (digestNeedsPassword) {
      await askForPassword(unlockPath, 'preview', loadMd5);
    } else if (!md5) {
      await loadMd5();
    } else if (await copyText(md5)) {
      showStatus('MD5 已复制。');
    } else {
      const range = document.createRange();
      range.selectNodeContents(digest);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      showStatus('请手动复制选中的 MD5。', true);
    }
  });

  return (file) => {
    const extension = fileExtension(file.name);
    const type = fileFormat(file).label;
    const exactSize = `${numberFormat.format(file.size)} 字节`;
    const created = byId('file-detail-created');

    if (!image) byId('file-detail-name').textContent = file.name;
    let displayType = type;
    if (extension) displayType = image ? extension.toUpperCase() : `${type} (.${extension})`;
    byId('file-detail-type').textContent = displayType;
    byId('file-detail-size').textContent = file.size < 1024 ? exactSize : `${byteLabel(file.size)}（${exactSize}）`;
    created.dateTime = file.createdAt;
    created.textContent = dateFormat.format(new Date(file.createdAt));
    byId('file-detail-expiry').textContent = file.expiresAt ? `${dateFormat.format(new Date(file.expiresAt))} 到期` : '永久';
    byId('file-detail-access').textContent = file.secure ? '安全分享' : '公开分享';

    section.hidden = false;
    void loadMd5();
  };
}
