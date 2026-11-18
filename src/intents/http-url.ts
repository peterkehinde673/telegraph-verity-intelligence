import { isIP } from "node:net";

/** Parse a complete HTTP(S) URL, or a bare host/path as HTTPS. */
export function parseHttpUrl(value: string): URL | null {
  const raw = value.trim();
  if (!raw || /[\s\\]/.test(raw)) return null;

  let candidate = raw;
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) {
    if (isIP(raw) === 6) candidate = `https://[${raw}]/`;
    else candidate = `https://${raw}`;
  }

  try {
    const url = new URL(candidate);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}
