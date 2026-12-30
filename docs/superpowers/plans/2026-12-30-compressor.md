# Compressor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local web app that shrinks videos to fit WhatsApp and resizes images.

**Architecture:** A Fastify server on the Mac serves one plain page and a small JSON API. Uploads stream to a temporary folder, a job queue runs ffmpeg or sharp, and the page polls for progress. Phones connect through a second listener that requires a key.

**Tech Stack:** Node 24 running TypeScript directly, Fastify 5, sharp, qrcode, ffmpeg, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-30-compressor-design.md`

## Global Constraints

- macOS, Node >= 24, ffmpeg and ffprobe on the PATH. No build step.
- Sizes are decimal: 1 MB = 1,000,000 bytes. WhatsApp limit 64 MB, aim 60 MB (0.9375 of any limit).
- Output: MP4, H.264 `yuv420p`, AAC, `+faststart`, two-pass libx264 `medium`.
- Never enlarge. Never modify an original. Output is never over the limit.
- HDR to normal colour: `scale=…:out_color_matrix=bt709:out_primaries=bt709:out_transfer=bt709`.
- Working files are deleted one hour after a job finishes and when the app closes.
- The main listener binds to 127.0.0.1 only.

## Review Focus

1. Portrait phone video stored sideways: comes out upright, not squashed (Task 2).
2. Video with no sound: compresses normally (Task 2).
3. Odd pixel dimensions: H.264 needs even numbers, so round rather than fail (Task 2).
4. File names with spaces, emoji, quotes or `../`: download under a sensible name, never escape the folder (Task 4).
5. Upload dropped part-way: no job is left behind and its files are removed (Task 4).

## Task 1: Video planning

**Files:** `package.json`, `tsconfig.json`, `.gitignore`, `src/plan.ts`, `test/plan.test.ts`

**Produces:**
- `interface VideoInfo { durationSec; width; height; fps; videoCodec; pixFmt; hdr; audioCodec: string | null; isMp4; sizeBytes; videoIndex; audioIndex: number | null }`, with width and height as displayed.
- `planVideo(info: VideoInfo, limitBytes: number): VideoPlan`, a union of `{ kind: 'keep' }`, `{ kind: 'impossible', minimumMb }` and `{ kind: 'encode', videoBitrate, audioBitrate, width, height, label, lowQuality }`.

- [ ] Failing tests: 1 min 1080p at 134 MB gives 1080p; 5 min gives 720p; 10 min gives 480p; 30 min sets `lowQuality`; 10 h is `impossible`; portrait 1080x1920 stays portrait; 640x360 is not enlarged; odd sizes become even; a small H.264/AAC MP4 gives `keep`, and the same file as HEVC or HDR does not; planned bits never exceed the limit.
- [ ] Implement. Ceilings: 6M/3.5M/1.8M for 1080p/720p/480p. Minimums to choose 1080p and 720p: 3M and 1.2M. All are multiplied by 1.5 above 31 fps. Low quality is under 400k; impossible is under 100k.
- [ ] Pass, commit.

## Task 2: Video encoding

**Files:** `src/exec.ts`, `src/probe.ts`, `src/video.ts`, `test/video.test.ts`

**Produces:**
- `run(cmd, args, { signal?, onLine? }): Promise<string>`, rejecting with `CommandError` that carries stderr.
- `probeVideo(path): Promise<VideoInfo>`
- `encodeVideo({ input, output, workDir, info, plan, limitBytes, signal, onProgress }): Promise<void>`, with progress from 0 to 1.

- [ ] Failing tests on generated clips: size under limit, H.264/AAC/yuv420p; no sound; rotated clip upright; odd size; HLG clip comes out tagged bt709 with reference white near white; abort stops ffmpeg; output carries no location tag.
- [ ] Implement. If the result is over the limit, scale the bitrate down and retry, three attempts at most.
- [ ] Pass, commit.

## Task 3: Images

**Files:** `src/sniff.ts`, `src/image.ts`, `test/image.test.ts`

**Produces:** `sniff(path): Promise<'jpeg' | 'png' | 'webp' | 'heif' | 'other'>` and `resizeImage({ input, kind, outputBase, workDir, longestSide, signal }): Promise<{ path, width, height }>`.

- [ ] Failing tests: longest side respected in both orientations; never enlarged; JPEG, PNG and WebP keep format; HEIC becomes JPEG; EXIF rotation applied; EXIF and GPS gone.
- [ ] Implement, pass, commit.

## Task 4: Jobs and server

**Files:** `src/jobs.ts`, `src/server.ts`, `test/server.test.ts`

**Produces:** `class Jobs { create; list; get; confirm; remove; sweep; close }` and `buildServer({ jobs, phone }): FastifyInstance`.

- `POST /api/jobs?name=&limitMb=&longestSide=` with the raw file as the body
- `GET /api/jobs`, `POST /api/jobs/:id/continue`, `DELETE /api/jobs/:id`, `GET /api/jobs/:id/file`
- Statuses: `checking`, `needs-confirm`, `queued`, `working`, `done`, `kept`, `failed`

- [ ] Failing tests: image and video round trips; unreadable file fails with a plain message while others carry on; awkward names; dropped upload cleans up; cancel removes files; sweep removes hour-old jobs; long video waits for confirmation; foreign `Host` and `Origin` refused.
- [ ] Implement with one video at a time and two images at a time. Pass, commit.

## Task 5: Phone access

**Files:** `src/phone.ts`, `src/main.ts`, `test/phone.test.ts`

**Produces:** `class Phone { open(): Promise<{ url, qrSvg }>; close() }`. The link's `?key=` sets an HttpOnly, SameSite=Strict cookie, then redirects to `/`.

- [ ] Failing tests: nothing listens before `open`; no key gives 403; wrong key gives 403; right key works, then the cookie works.
- [ ] Implement, plus `main.ts`: tool check, port 4747 or a free one, open the browser, clean up on exit and clear folders left by crashed runs. Pass, commit.

## Task 6: The page

**Files:** `public/index.html`, `public/style.css`, `public/app.js`

- [ ] Drop or choose files, size settings, progress, Save, Cancel, long-video confirmation, phone QR.
- [ ] Drive it in Chrome at desktop and phone widths and look at the screenshots. Commit.

## Task 7: README and publishing

**Files:** `README.md`, `LICENSE`, `docs/images/*`

- [ ] README with banner, real screenshots, quick start and how it works. Fresh review of the whole branch, fix findings, then create the public GitHub repo and push.
