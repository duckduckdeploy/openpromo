/**
 * What a file really is, from its first bytes. The type a browser or a website claims is only a
 * claim: ffmpeg and image libraries pick a reader from the content, and their rarer readers can
 * open other files, reach the network or be exploited. So nothing is opened unless it is one of
 * these, and ffmpeg is told which reader to use instead of guessing (lib/ffmpeg.ts).
 */
export type FileType = "png" | "jpeg" | "webp" | "gif" | "svg" | "mp4" | "webm" | "mp3" | "wav";

export function fileType(bytes: Uint8Array): FileType | null {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 4096));
  const ascii = (from: number, to: number) => head.toString("latin1", from, to);
  if (head.length < 4) return null;
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (/^GIF8[79]a/.test(ascii(0, 6))) return "gif";
  // AVIF and HEIC pictures share MP4's container.
  if (ascii(4, 8) === "ftyp") return /^(avi[fs]|hei[cfmsx]|hev[cmsx]|mif1|msf1)$/.test(ascii(8, 12)) ? null : "mp4";
  if (head.readUInt32BE(0) === 0x1a45dfa3) return "webm";
  // An ID3 tag, or an MPEG audio layer III frame header.
  if (ascii(0, 3) === "ID3" || (head[0] === 0xff && (head[1]! & 0xe6) === 0xe2)) return "mp3";
  if (/^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head.toString("utf8"))) return "svg";
  return null;
}

const EXPECTED: Record<string, FileType> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/mp4": "mp4",
};

export const matchesMime = (bytes: Uint8Array, mime: string) => EXPECTED[mime] !== undefined && EXPECTED[mime] === fileType(bytes);
