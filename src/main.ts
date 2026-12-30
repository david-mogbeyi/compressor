import { mkdtemp, readdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './exec.ts';
import { Jobs } from './jobs.ts';
import { buildServer } from './server.ts';

const DEFAULT_PORT = 4747;
const FOLDER = 'compressor-run-';

if (process.platform !== 'darwin') fail('Compressor runs on macOS only.');
for (const tool of ['ffmpeg', 'ffprobe']) {
  await run(tool, ['-version']).catch(() => fail(`${tool} is missing. Install it with: brew install ffmpeg`));
}

await clearCrashedRuns();
const jobs = new Jobs(await mkdtemp(join(tmpdir(), `${FOLDER}${process.pid}-`)));
const app = buildServer(jobs);
const url = await listen(Number(process.env.PORT) || DEFAULT_PORT);

setInterval(() => void jobs.sweep(), 60_000).unref();

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    await app.close();
    await jobs.close();
    process.exit(0);
  });
}

console.log(`\n  Compressor is ready at ${url}\n  Press Ctrl+C to stop.\n`);
if (!process.argv.includes('--no-open')) await run('open', [url]).catch(() => {});

async function listen(port: number): Promise<string> {
  try {
    await app.listen({ host: '127.0.0.1', port });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    await app.listen({ host: '127.0.0.1', port: 0 });
  }
  return `http://localhost:${(app.server.address() as AddressInfo).port}`;
}

/** Deletes working files from earlier runs that ended without tidying up. */
async function clearCrashedRuns(): Promise<void> {
  for (const name of await readdir(tmpdir())) {
    const pid = name.startsWith(FOLDER) ? Number.parseInt(name.slice(FOLDER.length), 10) : Number.NaN;
    if (pid > 0 && !isRunning(pid)) await rm(join(tmpdir(), name), { recursive: true, force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function fail(message: string): never {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}
