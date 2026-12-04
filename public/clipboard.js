export async function copyText(value) {
  if (typeof value !== 'string') {
    if (navigator.clipboard?.write && typeof ClipboardItem === 'function') {
      const blob = Promise.resolve(value).then((text) => new Blob([text], { type: 'text/plain' }));
      void blob.catch(() => {});
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
        return true;
      } catch {
        // Fall back to the regular clipboard path once the text is available.
      }
    }
    value = await value;
  }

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
    helper.focus({ preventScroll: true });
    helper.select();
    helper.setSelectionRange(0, helper.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    helper.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}
