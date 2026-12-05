import { bindPasswordDigits, showPasswordError, unlockShare } from './password.js';

const form = document.getElementById('secure-form');
const open = document.getElementById('open-verified-share');

function openShare(path) {
  form.hidden = true;
  open.href = path;
  open.hidden = false;
  location.assign(path);
}

const digits = bindPasswordDigits(form, async (password) => {
  openShare(await unlockShare(location.pathname, 'open', password));
});

async function restoreAccess() {
  try {
    const path = await unlockShare(location.pathname, 'open');
    if (path) {
      openShare(path);
      return;
    }
  } catch (error) {
    showPasswordError(form, error);
  }
  digits.focus();
}

void restoreAccess();
