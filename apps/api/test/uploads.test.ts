import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ffmpeg, inputArgs, isOrdinaryMedia } from "../src/lib/ffmpeg";
import { fileType } from "../src/lib/file-type";
import { mediaRoot } from "../src/lib/media-store";
import { readyUser } from "./client";

/** Uploads are opened by ffmpeg, so a file posing as another type must never reach it. */
let dir: string;
const make = async (name: string, args: string[]) => {
  const file = path.join(dir, name);
  await ffmpeg([...args, "-y", file]);
  return file;
};
const tone = ["-f", "lavfi", "-i", "sine=duration=1"];
const picture = ["-f", "lavfi", "-i", "testsrc=size=100x64:rate=2:duration=1"];

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "uploads-"));
});

async function upload(user: Awaited<ReturnType<typeof readyUser>>, bytes: Buffer, mime: string) {
  const form = new FormData();
  form.append("role", "music");
  form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), "track.mp3");
  const request = new Request("http://x", { method: "POST", body: form });
  return user.api.request("POST", `/api/projects/${user.project.id}/assets`, Buffer.from(await request.arrayBuffer()), { "content-type": request.headers.get("content-type")! });
}

describe("uploads", () => {
  it("takes ordinary clips and tracks", { timeout: 60_000 }, async () => {
    const user = await readyUser();
    const files: Array<[string, string, string[]]> = [
      ["a.mp3", "audio/mpeg", tone],
      ["a.wav", "audio/wav", tone],
      ["a.m4a", "audio/mp4", tone],
      ["a.mp4", "video/mp4", [...picture, ...tone, "-c:v", "libx264", "-pix_fmt", "yuv420p"]],
      ["a.webm", "video/webm", [...picture, ...tone, "-c:v", "libvpx", "-c:a", "libopus"]],
    ];
    for (const [name, mime, args] of files) {
      const res = await upload(user, await readFile(await make(name, args)), mime);
      expect(res, name).toMatchObject({ status: 201 });
      expect(res.body.data.durationMs, name).toBeGreaterThan(900);
    }
  });

  it("refuses files posing as another type, and keeps nothing of them", { timeout: 60_000 }, async () => {
    const user = await readyUser();
    const avi = await readFile(await make("x.avi", [...picture, "-c:v", "magicyuv"]));
    const manifest = Buffer.from('<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><BaseURL>file:///etc/passwd</BaseURL></MPD>');
    const playlist = Buffer.from("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n");
    for (const bytes of [avi, manifest, playlist, Buffer.from("PWN1:x\nid\n")])
      for (const mime of ["audio/mpeg", "video/mp4", "audio/wav", "image/png", "image/svg+xml"]) expect((await upload(user, bytes, mime)).status).toBe(400);
    // The right container around an unusual codec.
    const hidden = await readFile(await make("x.mkv", [...picture, "-c:v", "magicyuv"]));
    expect(fileType(hidden)).toBe("webm");
    expect((await upload(user, hidden, "video/webm")).status).toBe(400);
    expect(await readdir(path.join(mediaRoot(), user.project.id)).catch(() => [])).toEqual([]);
  });

  it("tells ffmpeg which reader to use, and refuses to open anything else", async () => {
    const text = path.join(dir, "list.mp3");
    await writeFile(text, "#EXTM3U\n");
    await expect(inputArgs(text)).rejects.toThrow(/Not an MP4/);
    expect(await isOrdinaryMedia(text)).toBe(false);
    const args = await inputArgs(await make("b.mp3", tone));
    expect(args).toEqual(expect.arrayContaining(["-protocol_whitelist", "file", "-f", "mp3"]));
  });
});
