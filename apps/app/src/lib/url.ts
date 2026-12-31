type Text = string | null | undefined;

/** Hostname without "www.", for a URL or a bare domain; "" when there is nothing to parse. */
export function hostOf(value: Text): string {
  if (!value) return "";
  try {
    return new URL(value.includes("://") ? value : `https://${value}`).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

/** Only http(s) links are ever rendered as anchors. */
export const safeHref = (value: Text): string | undefined => (value && /^https?:\/\//i.test(value) ? value : undefined);
