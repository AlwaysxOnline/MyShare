import { askForPassword } from './password.js';

export function bindShareTags(key, unlockPath) {
  const section = document.getElementById('share-tags');
  section.innerHTML = `
    <div class="share-tag-bar">
      <ul class="share-tag-list" aria-label="已添加的标签" hidden></ul>
      <button class="button share-tag-add" type="button" aria-controls="share-tag-form"><span aria-hidden="true">＋</span>添加标签</button>
    </div>
    <form id="share-tag-form" class="text-form share-tag-form" hidden>
      <input type="text" aria-label="标签" placeholder="输入标签" maxlength="40" autocomplete="off" required>
      <button class="button primary" type="submit">添加</button>
      <button class="button secondary share-tag-cancel" type="button">取消</button>
    </form>
    <p class="upload-message" role="status" hidden></p>`;

  const form = section.querySelector('form');
  const input = section.querySelector('input');
  const submit = section.querySelector('[type="submit"]');
  const add = section.querySelector('.share-tag-add');
  const cancel = section.querySelector('.share-tag-cancel');
  const list = section.querySelector('ul');
  const status = section.querySelector('[role="status"]');
  const path = `/api/shares/${key}/tags`;
  let editingTag;
  let pending = false;

  function showStatus(message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
    status.hidden = !message;
  }

  function openEditor(tag) {
    if (pending) return;
    editingTag = tag;
    input.value = tag ?? '';
    submit.textContent = tag === undefined ? '添加' : '保存';
    add.hidden = true;
    form.hidden = false;
    showStatus('');
    input.focus();
    input.select();
  }

  function closeEditor() {
    editingTag = undefined;
    form.hidden = true;
    form.reset();
    add.hidden = false;
    add.focus({ preventScroll: true });
  }

  function renderTags(tags) {
    list.replaceChildren();
    for (const tag of tags) {
      const entry = document.createElement('li');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = tag;
      edit.setAttribute('aria-label', `修改标签 ${tag}`);
      edit.title = '修改标签';
      edit.addEventListener('click', () => openEditor(tag));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `删除标签 ${tag}`);
      remove.title = '删除标签';
      remove.addEventListener('click', () => void requestTags('DELETE', { tag }));
      entry.append(edit, remove);
      list.append(entry);
    }
    list.hidden = tags.length === 0;
  }

  async function requestTags(method, payload, retry = true) {
    if (pending) return;
    pending = true;
    input.readOnly = true;
    submit.disabled = true;
    cancel.disabled = true;
    showStatus('');
    try {
      const response = await fetch(path, payload ? {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      } : undefined);
      if (response.status === 401 && method === 'GET') {
        section.hidden = true;
        return;
      }
      if (response.status === 401 && retry) {
        showStatus('请重新验证安全密码。', true);
        void askForPassword(unlockPath, 'preview', () => requestTags(method, payload, false));
        return;
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '标签操作失败，请重试。');
      const focusWasInList = list.contains(document.activeElement);
      renderTags(result.tags);
      section.hidden = false;
      if (method === 'POST' || method === 'PATCH') {
        closeEditor();
      } else if (method === 'DELETE') {
        if (payload.tag === editingTag) closeEditor();
        else if (focusWasInList) (list.querySelector('button') || (form.hidden ? add : input)).focus({ preventScroll: true });
      }
      const message = { POST: '标签已添加。', PATCH: '标签已修改。', DELETE: '标签已删除。' }[method];
      if (message) showStatus(message);
    } catch (error) {
      section.hidden = false;
      showStatus(error instanceof TypeError ? '连接失败，请重试。' : error.message, true);
    } finally {
      pending = false;
      input.readOnly = false;
      submit.disabled = false;
      cancel.disabled = false;
    }
  }

  function cancelEditor() {
    showStatus('');
    closeEditor();
  }

  add.addEventListener('click', () => openEditor());
  cancel.addEventListener('click', cancelEditor);
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing && !pending) cancelEditor();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const tag = input.value.trim();
    if (!tag) {
      showStatus('请输入标签。', true);
      input.focus();
      return;
    }
    if (editingTag === undefined) void requestTags('POST', { tag });
    else void requestTags('PATCH', { tag: editingTag, replacement: tag });
  });

  return () => requestTags('GET');
}
