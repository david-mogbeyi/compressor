import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { Jobs, type JobView } from '../src/jobs.ts';
import { buildServer } from '../src/server.ts';

const exec = promisify(execFile);
let dir: string;
let root: string;
let jobs: Jobs;
let app: FastifyInstance;
let base: string;
let photo: Buffer;
let clip: Buffer;
let longClip: Buffer;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'compressor-test-'));
  root = await mkdtemp(join(dir, 'jobs-'));
  jobs = new Jobs(root);
  // Spelled this way so the server only knows it as the phone address.
  app = buildServer(jobs, () => 'LOCALHOST');
  base = await app.listen({ host: '127.0.0.1', port: 0 });

  photo = await sharp({ create: { width: 1000, height: 500, channels: 3, background: 'teal' } }).jpeg().toBuffer();
  const make = async (name: string, ...args: string[]) => {
    await exec('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', ...args, join(dir, name)]);
    return readFile(join(dir, name));
  };
  clip = await make('clip.mov', 'testsrc2=s=640x360:r=30:d=2', '-c:v', 'mjpeg', '-q:v', '2');
  longClip = await make('long.mov', 'testsrc2=s=160x120:r=5:d=300', '-c:v', 'mjpeg', '-q:v', '2');
});
after(async () => {
  await app.close();
  await jobs.close();
  await rm(dir, { recursive: true, force: true });
});

async function send(body: Buffer, name: string, options: Record<string, string> = {}): Promise<JobView> {
  const query = new URLSearchParams({ id: randomUUID(), name, limitMb: '64', longestSide: '400', ...options });
  const response = await fetch(`${base}/api/jobs?${query}`, {
    method: 'POST', body: new Uint8Array(body), headers: { 'content-type': 'application/octet-stream' },
  });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json() as Promise<JobView>;
}

async function until(id: string, ...statuses: string[]): Promise<JobView> {
  for (let i = 0; i < 400; i++) {
    const list = await (await fetch(`${base}/api/jobs`)).json() as JobView[];
    const job = list.find((j) => j.id === id);
    if (job && statuses.includes(job.status)) return job;
    await sleep(25);
  }
  throw new Error(`job never became ${statuses}`);
}

test('resizes an image and gives it back', async () => {
  const { id } = await send(photo, 'beach.jpg');
  const job = await until(id, 'done', 'failed');
  assert.equal(job.status, 'done');
  assert.equal(job.detail, '400 × 200');
  assert.equal(job.outputName, 'beach-small.jpg');
  assert.deepEqual(await readdir(join(root, id)), ['output.jpg'], 'the uploaded copy is deleted');
  const file = await fetch(`${base}/api/jobs/${id}/file`);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.length, job.outputBytes);
  assert.equal((await sharp(bytes).metadata()).width, 400);
});

test('compresses a video and gives it back as MP4', async () => {
  const { id } = await send(clip, 'party.mov', { limitMb: '1' });
  const job = await until(id, 'done', 'failed');
  assert.equal(job.status, 'done');
  assert.equal(job.outputName, 'party-small.mp4');
  assert.ok(job.outputBytes! <= 1_000_000);
  const file = await fetch(`${base}/api/jobs/${id}/file`);
  assert.equal(file.headers.get('content-type'), 'video/mp4');
  assert.equal((await file.arrayBuffer()).byteLength, job.outputBytes);
});

test('one unreadable file does not stop the others', async () => {
  const bad = await send(Buffer.from('hello'), 'notes.txt');
  const good = await send(photo, 'ok.jpg');
  const failed = await until(bad.id, 'failed');
  assert.match(failed.message!, /can’t be read/);
  assert.equal((await until(good.id, 'done', 'failed')).status, 'done');
  assert.equal((await fetch(`${base}/api/jobs/${bad.id}/file`)).status, 404);
});

test('a damaged image fails with a plain message', async () => {
  const { id } = await send(photo.subarray(0, 60), 'broken.jpg');
  assert.match((await until(id, 'failed')).message!, /can’t be read/);
});

test('copes with awkward file names', async () => {
  const names = {
    'Mum’s birthday 🎂 "best".jpeg': 'Mum’s birthday 🎂 "best"-small.jpg',
    '../../etc/passwd.png': 'passwd-small.jpg',
    'fête\r\nX-Bad: 1.jpg': 'fêteX-Bad: 1-small.jpg',
    '.jpg': 'file-small.jpg',
  };
  for (const [name, expected] of Object.entries(names)) {
    const { id } = await send(photo, name);
    const job = await until(id, 'done', 'failed');
    assert.equal(job.outputName, expected);
    const header = (await fetch(`${base}/api/jobs/${id}/file`)).headers.get('content-disposition')!;
    assert.equal(decodeURIComponent(header.split("filename*=UTF-8''")[1]!), expected);
  }
  assert.deepEqual((await readdir(dir)).filter((f) => f.includes('passwd')), []);
});

test('a dropped upload leaves nothing behind', async () => {
  const before = await readdir(root);
  const socket = connect(Number(new URL(base).port), '127.0.0.1');
  socket.write(`POST /api/jobs?id=${randomUUID()}&name=x.mov&limitMb=64&longestSide=400 HTTP/1.1\r\nHost: ${new URL(base).host}\r\nContent-Type: application/octet-stream\r\nContent-Length: 1000000\r\n\r\npartial`);
  await sleep(150);
  assert.equal((await readdir(root)).length, before.length + 1);
  socket.destroy();
  await sleep(150);
  assert.deepEqual(await readdir(root), before);
});

test('long videos wait for a yes, and can be cancelled', async () => {
  const { id } = await send(longClip, 'lecture.mov', { limitMb: '10' });
  const waiting = await until(id, 'needs-confirm');
  assert.match(waiting.message!, /Document/);
  assert.equal((await fetch(`${base}/api/jobs/${id}/continue`, { method: 'POST' })).status, 200);
  await until(id, 'queued', 'working', 'done');
  assert.equal((await fetch(`${base}/api/jobs/${id}`, { method: 'DELETE' })).status, 204);
  assert.ok(!(await readdir(root)).includes(id));
  assert.equal(jobs.get(id), undefined);
});

test('says what size would work when the limit is impossible', async () => {
  const { id } = await send(longClip, 'lecture.mov', { limitMb: '1' });
  assert.match((await until(id, 'failed')).message!, /at least \d+ MB/);
});

test('clears finished jobs after an hour', async () => {
  const { id } = await send(photo, 'old.jpg');
  await until(id, 'done');
  await jobs.sweep(Date.now() + 59 * 60_000);
  assert.ok(jobs.get(id));
  await jobs.sweep(Date.now() + 61 * 60_000);
  assert.equal(jobs.get(id), undefined);
  assert.ok(!(await readdir(root)).includes(id));
});

test('says so when the disk is too full for a file', async () => {
  const { host, port } = new URL(base);
  const socket = connect(Number(port), '127.0.0.1');
  socket.write(`POST /api/jobs?id=${randomUUID()}&name=x.mov&limitMb=64&longestSide=400 HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/octet-stream\r\nContent-Length: 9000000000000000\r\n\r\n`);
  const [reply] = await once(socket, 'data') as [Buffer];
  socket.destroy();
  assert.match(reply.toString(), /^HTTP\/1\.1 507 [\s\S]*disk is full/);
});

test('refuses ids that are unsafe or already used', async () => {
  const post = (id: string) => fetch(`${base}/api/jobs?${new URLSearchParams({ id, name: 'a.jpg', limitMb: '64', longestSide: '400' })}`, {
    method: 'POST', body: new Uint8Array(photo), headers: { 'content-type': 'application/octet-stream' },
  });
  assert.equal((await post('../../../../tmp/escape')).status, 400);
  const id = randomUUID();
  assert.equal((await post(id)).status, 201);
  assert.equal((await post(id)).status, 409);
  assert.equal((await until(id, 'done', 'failed')).status, 'done');
});

test('a phone with the key reaches the app', async () => {
  const link = await (await fetch(`${base}/api/phone`, { method: 'POST' })).json() as { url: string };
  const { port, searchParams } = new URL(link.url);
  const req = request({
    port, host: 'localhost', path: '/api/jobs', agent: false,
    headers: { host: `LOCALHOST:${port}`, cookie: `compressor_key=${searchParams.get('key')}` },
  }).end();
  const [response] = await once(req, 'response') as [{ statusCode: number; resume(): void }];
  response.resume();
  assert.equal(response.statusCode, 200);
  assert.equal((await fetch(`${base}/api/phone`, { method: 'DELETE' })).status, 204);
});

test('rejects bad settings', async () => {
  for (const bad of ['limitMb=0&longestSide=400', 'limitMb=64&longestSide=abc', 'limitMb=-5&longestSide=400']) {
    const response = await fetch(`${base}/api/jobs?id=${randomUUID()}&name=a.jpg&${bad}`, {
      method: 'POST', body: 'x', headers: { 'content-type': 'application/octet-stream' },
    });
    assert.equal(response.status, 400);
  }
});

test('other websites cannot use the app', async () => {
  const foreignHost = await app.inject({ url: '/api/jobs', headers: { host: 'evil.example' } });
  assert.equal(foreignHost.statusCode, 403);
  const foreignOrigin = await app.inject({
    method: 'DELETE', url: '/api/jobs/x', headers: { host: 'localhost:4747', origin: 'https://evil.example' },
  });
  assert.equal(foreignOrigin.statusCode, 403);
  const own = await app.inject({ url: '/api/jobs', headers: { host: 'localhost:4747', origin: 'http://localhost:4747' } });
  assert.equal(own.statusCode, 200);
});
