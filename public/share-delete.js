let controls;

function createDeleteDialog() {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-labelledby', 'delete-title');
  dialog.setAttribute('aria-describedby', 'delete-description');
  dialog.innerHTML = `
    <div class="dialog-inner">
      <div class="dialog-header"><h2 id="delete-title">删除分享？</h2></div>
      <p class="dialog-filename"></p>
      <p id="delete-description" class="delete-description"></p>
      <p class="upload-message" role="status" data-error="true" hidden></p>
      <form method="dialog" class="delete-actions">
        <button class="button secondary" type="submit" autofocus>取消</button>
        <button class="button danger" type="button">确认删除</button>
      </form>
    </div>`;
  const cancel = dialog.querySelector('button[type="submit"]');
  const confirm = dialog.querySelector('.danger');
  dialog.addEventListener('cancel', (event) => {
    if (confirm.disabled) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) confirm.onclick = null;
  });
  document.body.append(dialog);
  return {
    dialog, cancel, confirm,
    label: dialog.querySelector('.dialog-filename'),
    description: dialog.querySelector('.delete-description'),
    message: dialog.querySelector('.upload-message'),
  };
}

export function openDeleteShare({ id, name, kind }, onDeleted) {
  const { dialog, cancel, confirm, label, description, message } = (controls ??= createDeleteDialog());
  if (dialog.open) return;
  label.textContent = name;
  description.textContent = kind === 'bundle'
    ? '组合链接和二维码将失效，原文件仍可单独下载。'
    : '内容将从服务器删除，已发出的链接和二维码也会失效。';
  message.hidden = true;
  confirm.onclick = async () => {
    cancel.disabled = confirm.disabled = true;
    message.hidden = true;
    try {
      const response = await fetch(`/api/shares/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!response.ok && response.status !== 404) throw new Error('删除失败');
    } catch {
      message.textContent = '删除失败，请重试。';
      message.hidden = false;
      return;
    } finally {
      cancel.disabled = confirm.disabled = false;
    }
    dialog.close();
    onDeleted(id);
  };
  dialog.showModal();
}

export function showPreviewDelete(share) {
  const button = document.getElementById('delete-share');
  button.onclick = () => openDeleteShare(share, () => location.replace('/'));
  button.hidden = false;
}
