import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { planVideo } from '../src/plan.ts';
import { probeVideo } from '../src/probe.ts';
import { encodeVideo } from '../src/video.ts';

const exec = promisify(execFile);
const ffmpeg = (...args: string[]) => exec('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
const noisy = (size: string, seconds: number) =>
  ['-f', 'lavfi', '-i', `testsrc2=s=${size}:r=30:d=${seconds},noise=alls=30:allf=t`];
const tone = (seconds: number) => ['-f', 'lavfi', '-i', `sine=d=${seconds}`];

let dir: string;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'compressor-test-')); });
after(() => rm(dir, { recursive: true, force: true }));

async function compress(input: string, limitBytes: number, signal?: AbortSignal) {
  const workDir = await mkdtemp(join(dir, 'job-'));
  const output = join(workDir, 'output.mp4');
  const info = await probeVideo(input);
  const plan = planVideo(info, limitBytes);
  assert.equal(plan.kind, 'encode');
  if (plan.kind !== 'encode') throw new Error('unreachable');
  const progress: number[] = [];
  await encodeVideo({
    input, output, workDir, info, plan, limitBytes,
    signal: signal ?? new AbortController().signal,
    onProgress: (p) => progress.push(p),
  });
  return { output, before: info, after: await probeVideo(output), size: (await stat(output)).size, progress };
}

test('fits the limit and produces a WhatsApp-friendly file', async () => {
  const input = join(dir, 'big.mp4');
  await ffmpeg('-f', 'lavfi', '-i', 'mandelbrot=s=1280x720:r=30,noise=alls=8:allf=t', ...tone(6), '-t', '6',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-metadata', 'location=+06.5244+003.3792/', input);
  const limit = 2_000_000;
  assert.ok((await stat(input)).size > limit);

  const result = await compress(input, limit);
  assert.ok(result.size <= limit, `${result.size} is over the limit`);
  assert.ok(result.size > limit * 0.6, `${result.size} wastes too much of the limit`);
  assert.equal(result.after.videoCodec, 'h264');
  assert.equal(result.after.pixFmt, 'yuv420p');
  assert.equal(result.after.audioCodec, 'aac');
  assert.equal(result.after.isMp4, true);
  assert.ok(Math.abs(result.after.durationSec - 6) < 0.2);

  assert.ok(result.progress.length > 0);
  assert.ok(result.progress.every((p, i, all) => p >= 0 && p <= 1 && p >= (all[i - 1] ?? 0)));

  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_format', result.output]);
  assert.doesNotMatch(stdout, /location/i);

  // The index comes before the picture data, so playback can start before the whole file arrives.
  const bytes = await readFile(result.output);
  assert.ok(bytes.indexOf('moov') < bytes.indexOf('mdat'));
});

test('tries again when the first result is too big', async () => {
  const input = join(dir, 'static.mp4');
  await ffmpeg(...noisy('1280x720', 3), '-c:v', 'libx264', '-preset', 'ultrafast', input);
  const { size } = await compress(input, 1_000_000);
  assert.ok(size <= 1_000_000, `${size} is over the limit`);
});

test('handles video with no sound and odd dimensions', async () => {
  const input = join(dir, 'silent.mov');
  await ffmpeg(...noisy('321x241', 2), '-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj444p', input);
  const { after: out } = await compress(input, 1_000_000);
  assert.equal(out.audioCodec, null);
  assert.equal(out.pixFmt, 'yuv420p');
  assert.deepEqual([out.width, out.height], [320, 240]);
});

test('sideways phone video comes out upright', async () => {
  const flat = join(dir, 'flat.mov');
  const input = join(dir, 'rotated.mov');
  // Left half red, right half blue. Turned a quarter, red and blue must stack vertically.
  await ffmpeg('-f', 'lavfi', '-i', 'color=red:s=320x360:r=30:d=1', '-f', 'lavfi', '-i', 'color=blue:s=320x360:r=30:d=1',
    '-filter_complex', 'hstack', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', flat);
  await ffmpeg('-display_rotation', '-90', '-i', flat, '-c', 'copy', input);
  const { output, before: src, after: out } = await compress(input, 5_000_000);
  assert.deepEqual([src.width, src.height], [360, 640]);
  assert.deepEqual([out.width, out.height], [360, 640]);
  const { stdout } = await exec('ffmpeg', ['-loglevel', 'error', '-i', output, '-frames:v', '1', '-vf', 'scale=1:2:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer' });
  const [r1 = 0, , b1 = 0, r2 = 0, , b2 = 0] = stdout;
  assert.ok(r1 > b1 && b2 > r2, `expected red above blue, got ${[...stdout]}`);
});

// Signal levels from the HLG standard (BT.2408): white paper sits at 75%, an 18% grey card at 38%.
for (const { name, level, min, max } of [
  { name: 'white', level: 0.75, min: 245, max: 255 },
  { name: 'mid-grey', level: 0.38, min: 100, max: 125 },
]) test(`HDR ${name} becomes normal colour at the right brightness`, async () => {
  const raw = join(dir, `${name}.yuv`);
  const input = join(dir, `${name}.mov`);
  const frame = new Uint16Array(320 * 240 * 1.5).fill(512);
  frame.fill(Math.round(64 + 876 * level), 0, 320 * 240);
  await writeFile(raw, Buffer.concat(Array.from({ length: 15 }, () => Buffer.from(frame.buffer))));
  await ffmpeg('-f', 'rawvideo', '-pix_fmt', 'yuv420p10le', '-s', '320x240', '-r', '30', '-i', raw,
    '-vf', 'setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc', '-c:v', 'libx265', '-x265-params', 'log-level=error', '-tag:v', 'hvc1', input);
  const { output, before: src, after: out } = await compress(input, 5_000_000);
  assert.equal(src.hdr, true);
  assert.equal(out.hdr, false);
  const { stdout } = await exec('ffmpeg', ['-loglevel', 'error', '-i', output, '-frames:v', '1', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer' });
  for (const channel of stdout) assert.ok(channel >= min && channel <= max, `expected ${min} to ${max}, got ${[...stdout]}`);
});

test('stops when cancelled', async () => {
  const input = join(dir, 'cancel.mp4');
  await ffmpeg(...noisy('1280x720', 8), '-c:v', 'libx264', '-preset', 'ultrafast', input);
  const started = Date.now();
  await assert.rejects(compress(input, 2_000_000, AbortSignal.timeout(150)), { name: 'AbortError' });
  assert.ok(Date.now() - started < 2000);
});

test('rejects files that are not video', async () => {
  const input = join(dir, 'notes.mp4');
  await writeFile(input, 'just some text');
  await assert.rejects(probeVideo(input), /can’t be read as a video/);
});
