function readAuthorization(status, readResult, password) {
  if (password === undefined && [400, 401].includes(status)) return null;
  if (status === 400) throw new Error('安全密码格式无效。');

  const result = readResult();
  if (status !== 200) throw new Error(result.error || '验证失败，请重试。');
  return result;
}

export async function requestShareAccess(path, action, password) {
  const response = await fetch(`${path}?action=${action}`, {
    method: 'POST',
    headers: password === undefined ? {} : { 'X-Share-Password': password },
  });
  const result = await response.json();
  return readAuthorization(response.status, () => result, password);
}

export async function unlockShare(path, action, password) {
  return (await requestShareAccess(path, action, password))?.path ?? null;
}

export function requestShareAccessDuringGesture(path, action, password) {
  const request = new XMLHttpRequest();
  try {
    // The legacy clipboard requires the verified content within the current gesture.
    request.open('POST', `${path}?action=${action}`, false);
    if (password !== undefined) request.setRequestHeader('X-Share-Password', password);
    request.send();
  } catch {
    throw new TypeError('连接失败，请重试。');
  }
  return readAuthorization(request.status, () => JSON.parse(request.responseText), password);
}

export function showPasswordError(form, error) {
  const status = form.querySelector('[role="status"]');
  status.textContent = error instanceof TypeError ? '连接失败，请重试。' : error.message;
  status.hidden = false;
}

export function createPasswordDigits(group, { masked = true, onChange } = {}) {
  const fields = Array.from({ length: 4 }, (_, index) => {
    const field = document.createElement('input');
    field.type = masked ? 'password' : 'text';
    field.inputMode = 'numeric';
    field.autocomplete = 'off';
    field.setAttribute('aria-label', `第 ${index + 1} 位`);
    group.append(field);
    return field;
  });
  function focus(index) {
    const field = fields[index];
    field.focus();
    field.select();
  }

  function enterDigits(index, value) {
    const digits = value.replace(/[^0-9]/g, '').slice(0, fields.length);
    if (!digits) {
      fields[index].value = '';
      onChange?.();
      return;
    }
    const start = digits.length === fields.length ? 0 : index;
    for (const [offset, digit] of [...digits.slice(0, fields.length - start)].entries()) {
      fields[start + offset].value = digit;
    }
    const next = fields.findIndex((field, position) => position >= start && !field.value);
    const empty = next === -1 ? fields.findIndex((field) => !field.value) : next;
    if (empty !== -1) focus(empty);
    onChange?.();
  }

  for (const [index, field] of fields.entries()) {
    field.addEventListener('focus', () => field.select());
    if (!masked) field.addEventListener('click', () => field.select());
    field.addEventListener('input', () => enterDigits(index, field.value));
    field.addEventListener('paste', (event) => {
      event.preventDefault();
      if (!field.readOnly) enterDigits(index, event.clipboardData.getData('text'));
    });
    field.addEventListener('keydown', (event) => {
      if (field.readOnly) return;
      if (event.key === 'Backspace' && !field.value && index > 0) {
        event.preventDefault();
        fields[index - 1].value = '';
        focus(index - 1);
        onChange?.();
      }
    });
  }
  return {
    focus: () => focus(0),
    get value() { return fields.map((field) => field.value).join(''); },
    setValue(value) {
      for (const [index, field] of fields.entries()) field.value = value[index] ?? '';
      onChange?.();
    },
    setReadOnly(readOnly) {
      for (const field of fields) field.readOnly = readOnly;
    },
  };
}

export function bindPasswordDigits(form, verify) {
  const group = form.querySelector('.password-digits');
  const status = form.querySelector('[role="status"]');
  const digits = createPasswordDigits(group, { onChange: () => void validate() });
  let pending = false;

  async function validate() {
    const password = digits.value;
    if (pending || password.length !== 4) return;

    pending = true;
    status.hidden = true;
    group.setAttribute('aria-busy', 'true');
    digits.setReadOnly(true);
    let failed = false;
    try {
      await verify(password);
      form.reset();
    } catch (error) {
      form.reset();
      showPasswordError(form, error);
      failed = true;
    } finally {
      pending = false;
      group.removeAttribute('aria-busy');
      digits.setReadOnly(false);
      if (failed) digits.focus();
    }
  }

  form.addEventListener('submit', (event) => event.preventDefault());
  return {
    focus: digits.focus,
    get pending() { return pending; },
  };
}

let latestRequest = 0;
let dialogDigits;
let submitPassword;

export async function askForPassword(path, action, onVerified, requestAccess = unlockShare) {
  const dialog = document.getElementById('password-dialog');
  if (dialog.open) return;
  const request = ++latestRequest;
  const form = dialog.querySelector('form');
  const cancel = form.querySelector('[type="button"]');
  let error;
  let target;

  try {
    target = await requestAccess(path, action);
  } catch (failure) {
    error = failure;
  }
  if (request !== latestRequest || dialog.open) return;
  if (target) {
    await onVerified(target);
    return;
  }

  form.reset();
  form.querySelector('[role="status"]').hidden = true;
  if (error) showPasswordError(form, error);

  dialogDigits ??= bindPasswordDigits(form, (password) => submitPassword(password));
  submitPassword = async (password) => {
    cancel.disabled = true;
    try {
      const verified = await requestAccess(path, action, password);
      dialog.close();
      await onVerified(verified);
    } finally {
      cancel.disabled = false;
    }
  };
  cancel.onclick = () => dialog.close();
  dialog.oncancel = (event) => {
    if (dialogDigits.pending) event.preventDefault();
  };
  dialog.showModal();
  dialogDigits.focus();
}
