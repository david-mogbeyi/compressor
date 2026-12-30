import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { resizeImage } from '../src/image.ts';
import { sniff } from '../src/sniff.ts';

const exec = promisify(execFile);
let dir: string;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'compressor-test-')); });
after(() => rm(dir, { recursive: true, force: true }));

/** Left half red, right half blue. */
const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: 'red' } }).composite([{
    input: { create: { width: width / 2, height, channels: 3, background: 'blue' } }, left: width / 2, top: 0,
  }]);

async function resize(input: string, longestSide: number) {
  const workDir = await mkdtemp(join(dir, 'job-'));
  const kind = await sniff(input);
  assert.notEqual(kind, 'other');
  if (kind === 'other') throw new Error('unreachable');
  return resizeImage({ input, kind, workDir, longestSide, signal: new AbortController().signal });
}

test('limits the longest side in either orientation', async () => {
  await picture(2000, 1000).jpeg().toFile(join(dir, 'wide'));
  await picture(1000, 2000).jpeg().toFile(join(dir, 'tall'));
  const wide = await resize(join(dir, 'wide'), 800);
  const tall = await resize(join(dir, 'tall'), 800);
  assert.deepEqual([wide.width, wide.height], [800, 400]);
  assert.deepEqual([tall.width, tall.height], [400, 800]);
});

test('never enlarges', async () => {
  await picture(300, 200).png().toFile(join(dir, 'tiny'));
  const out = await resize(join(dir, 'tiny'), 1600);
  assert.deepEqual([out.width, out.height], [300, 200]);
});

test('keeps JPEG, PNG and WebP as they are', async () => {
  for (const format of ['jpeg', 'png', 'webp'] as const) {
    await picture(400, 200).toFormat(format).toFile(join(dir, format));
    const out = await resize(join(dir, format), 100);
    assert.equal((await sharp(out.path).metadata()).format, format);
  }
});

test('turns HEIC into JPEG', async () => {
  await picture(800, 600).jpeg().toFile(join(dir, 'photo.jpg'));
  await exec('sips', ['-s', 'format', 'heic', join(dir, 'photo.jpg'), '--out', join(dir, 'photo.heic')]);
  await exec('mv', [join(dir, 'photo.heic'), join(dir, 'photo')]);
  const out = await resize(join(dir, 'photo'), 400);
  assert.equal((await sharp(out.path).metadata()).format, 'jpeg');
  assert.match(out.path, /\.jpg$/);
  assert.deepEqual([out.width, out.height], [400, 300]);
});

test('turns photos upright and removes location data', async () => {
  const input = join(dir, 'gps');
  await picture(800, 400).jpeg().withExif({
    IFD0: { Orientation: '6', Make: 'Phone' },
    IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '6/1 31/1 0/1' },
  }).withMetadata({ orientation: 6 }).toFile(input);
  assert.equal((await sharp(input).metadata()).orientation, 6);

  const out = await resize(input, 400);
  assert.deepEqual([out.width, out.height], [200, 400]);
  const meta = await sharp(out.path).metadata();
  assert.equal(meta.exif, undefined);
  assert.equal(meta.xmp, undefined);
  const { data } = await sharp(out.path).resize(1, 2, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0]! > data[2]! && data[5]! > data[3]!, 'expected red above blue');
});

test('recognises files by content, not name', async () => {
  await writeFile(join(dir, 'fake.jpg'), 'not a picture');
  assert.equal(await sniff(join(dir, 'fake.jpg')), 'other');
  await writeFile(join(dir, 'empty.png'), '');
  assert.equal(await sniff(join(dir, 'empty.png')), 'other');
});
