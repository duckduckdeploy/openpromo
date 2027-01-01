/**
 * Copies text, falling back to selecting `fallbackId`'s text and the old copy command.
 * navigator.clipboard only exists on HTTPS and localhost, so plain-http self-hosted installs need this.
 */
export async function copyText(text: string, fallbackId?: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = fallbackId ? document.getElementById(fallbackId) : null;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return false;
    field.focus();
    field.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }
}
