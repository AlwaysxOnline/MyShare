export async function copyText(value) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // The modern clipboard API can be unavailable on a local network.
    }
  }

  const previousFocus = document.activeElement;
  const helper = document.createElement('textarea');
  helper.className = 'clipboard-helper';
  helper.value = value;
  helper.readOnly = true;
  const container = document.querySelector('dialog[open]') || document.body;
  container.append(helper);

  try {
    helper.focus();
    helper.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    helper.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}
