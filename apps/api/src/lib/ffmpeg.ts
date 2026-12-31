import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { type FileType, fileType } from "./file-type";

let resolved: string | null = null;

/**
 * FFMPEG_PATH, else the binary ffmpeg-static downloaded (development), else "ffmpeg" on the PATH.
 * Read from process.env rather than env.ts so the test fake can use it before the app's env exists.
 */
export function ffmpegPath(): string {
  if (resolved) return resolved;
  if (process.env.FFMPEG_PATH) return (resolved = process.env.FFMPEG_PATH);
  try {
    const bundled = createRequire(import.meta.url)("ffmpeg-static") as string | null;
    if (bundled) return (resolved = bundled);
  } catch {
    // Not installed (the Docker image uses the system ffmpeg).
  }
  return (resolved = "ffmpeg");
}

// The reader for each kind of file, and the only decoders it may use.
const READERS: Partial<Record<FileType, string>> = { mp4: "mov", webm: "matroska", mp3: "mp3", wav: "wav" };
const CODECS = ["h264", "hevc", "vp8", "vp9", "av1", "mpeg4", "aac", "mp3", "opus", "vorbis", "alac", "flac", "pcm_u8", "pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_f32le"];
// Cover art inside music files, captions, and the names some decoders go by.
const DECODERS = [...CODECS, "mjpeg", "png", "mov_text", "mp3float", "libdav1d", "libvpx", "libvpx-vp9", "libopus", "libvorbis"];
const HARMLESS = new Set([...CODECS, "mjpeg", "png", "mov_text", "none", "bin_data"]);

/**
 * The arguments that open a file someone else made. ffmpeg would otherwise choose a reader from the
 * content, and playlists or rare formats posing as an MP3 can read other files or run code. Throws
 * for anything that is not MP4, WebM, MP3 or WAV.
 */
export async function inputArgs(file: string): Promise<string[]> {
  const handle = await open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    const type = fileType(buffer.subarray(0, bytesRead));
    const reader = type && READERS[type];
    if (!reader) throw new Error("Not an MP4, WebM, MP3 or WAV file");
    return ["-protocol_whitelist", "file", "-codec_whitelist", DECODERS.join(","), "-f", reader, "-i", file];
  } finally {
    await handle.close();
  }
}

/** ffmpeg gets what it needs to start and none of the app's secrets. */
function childEnv(): NodeJS.ProcessEnv {
  const keep = ["PATH", "Path", "SystemRoot", "TEMP", "TMP", "TMPDIR", "LANG", "LD_LIBRARY_PATH"];
  return Object.fromEntries(keep.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))) as NodeJS.ProcessEnv;
}

/** Runs ffmpeg with these arguments; resolves with its stderr (where it reports), rejects on a non-zero exit. */
export function ffmpeg(args: string[], options: { signal?: AbortSignal } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", ...args], { signal: options.signal, windowsHide: true, env: childEnv() });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      // Keep the tail only: long renders print a progress line per frame.
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split("\n").slice(-4).join(" | ")}`));
    });
  });
}

/**
 * Whether an uploaded clip or track holds only common formats. Later steps (the renderer's own
 * ffmpeg, Chrome) open the file without our limits, so anything else is turned away here.
 */
export async function isOrdinaryMedia(file: string): Promise<boolean> {
  const report = await inputArgs(file)
    .then((input) => ffmpeg([...input, "-t", "1", "-f", "null", "-"], { signal: AbortSignal.timeout(60_000) }))
    .catch(() => null);
  if (!report) return false;
  const input = report.split(/^Output #0/m)[0]!;
  const streams = [...input.matchAll(/^\s*Stream #0:\d+.*?: (?:Video|Audio|Subtitle|Data|Attachment|Unknown): (\w+)/gm)];
  return streams.length > 0 && streams.every((stream) => HARMLESS.has(stream[1]!));
}

/** Duration of an audio or video file in milliseconds, read from ffmpeg's report (no ffprobe needed). */
export async function mediaDurationMs(file: string): Promise<number | null> {
  // "-f null -" decodes the whole file, which gives an exact time even for VBR MP3s.
  const report = await inputArgs(file)
    .then((input) => ffmpeg([...input, "-f", "null", "-"]))
    .catch((error: Error) => error.message);
  const times = [...report.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const last = times.at(-1) ?? report.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!last) return null;
  const [, h, m, s] = last;
  return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
}

/** Video width and height from ffmpeg's stream report. */
export async function videoSize(file: string): Promise<{ width: number; height: number } | null> {
  const report = await inputArgs(file)
    .then((input) => ffmpeg([...input, "-f", "null", "-t", "0", "-"]))
    .catch((error: Error) => error.message);
  const match = report.match(/Video:.*?, (\d{2,5})x(\d{2,5})/);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

/**
 * Where a voice clip is speaking, in ms from its start, from ffmpeg's silencedetect. Captions pin
 * phrases to these stretches. Pauses shorter than 90 ms are breaths inside a phrase and are ignored.
 */
export async function voicedSpans(file: string, durationMs: number): Promise<Array<{ startMs: number; endMs: number }>> {
  const report = await inputArgs(file)
    .then((input) => ffmpeg([...input, "-af", "silencedetect=noise=-38dB:d=0.09", "-f", "null", "-"]))
    .catch(() => null);
  if (!report) return [];
  const silences: Array<[number, number]> = [];
  let open: number | null = null;
  for (const match of report.matchAll(/silence_(start|end): (-?\d+(?:\.\d+)?)/g)) {
    const ms = Math.max(0, Math.round(Number(match[2]) * 1000));
    if (match[1] === "start") open = ms;
    else if (open !== null) {
      silences.push([open, ms]);
      open = null;
    }
  }
  if (open !== null) silences.push([open, durationMs]);
  const spans: Array<{ startMs: number; endMs: number }> = [];
  let at = 0;
  for (const [start, end] of silences) {
    if (start - at >= 60) spans.push({ startMs: at, endMs: start });
    at = Math.max(at, end);
  }
  if (durationMs - at >= 60) spans.push({ startMs: at, endMs: durationMs });
  return spans;
}
