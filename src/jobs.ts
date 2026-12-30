import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DiskFullError, freeBytes, meansDiskFull } from './disk.ts';
import { CommandError, UserError } from './exec.ts';
import { resizeImage } from './image.ts';
import { type EncodePlan, planVideo, type VideoInfo } from './plan.ts';
import { probeVideo } from './probe.ts';
import { type ImageKind, sniff } from './sniff.ts';
import { encodeVideo } from './video.ts';

const KEEP_MS = 60 * 60_000;

export type JobStatus = 'checking' | 'needs-confirm' | 'queued' | 'working' | 'done' | 'kept' | 'failed';

/** What the page sees. */
export interface JobView {
  id: string;
  name: string;
  status: JobStatus;
  progress: number;
  inputBytes: number;
  outputBytes?: number;
  outputName?: string;
  detail?: string;
  message?: string;
}

interface Job {
  view: JobView;
  dir: string;
  limitBytes: number;
  longestSide: number;
  cancel: AbortController;
  /** When the job last stopped needing the computer, for clearing it later. */
  idleSince?: number;
  outputPath?: string;
  video?: { info: VideoInfo; plan: EncodePlan };
  work: Promise<void>;
}

export interface NewJob {
  /** Chosen by the page, so it can cancel an upload before hearing back about it. */
  id: string;
  name: string;
  limitBytes: number;
  longestSide: number;
  body: Readable;
  /** How large the upload says it is. */
  expectedBytes?: number;
}

export class Jobs {
  readonly #root: string;
  readonly #jobs = new Map<string, Job>();
  // ffmpeg already uses every core, so a second video at once would only slow both.
  readonly #videos = new Lane(1);
  readonly #images = new Lane(2);

  constructor(root: string) {
    this.#root = root;
  }

  /** Saves the upload, then carries on in the background. */
  async create({ id, name, limitBytes, longestSide, body, expectedBytes = 0 }: NewJob): Promise<JobView> {
    if (expectedBytes > await freeBytes(this.#root)) throw new DiskFullError();
    const dir = join(this.#root, id);
    const input = join(dir, 'input');
    await mkdir(dir).catch((error: NodeJS.ErrnoException) => {
      throw error.code === 'EEXIST' ? new UserError('That file has already been added.') : error;
    });
    try {
      await pipeline(body, createWriteStream(input));
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw meansDiskFull(error) ? new DiskFullError() : error;
    }
    const job: Job = {
      view: { id, name: cleanName(name), status: 'checking', progress: 0, inputBytes: (await stat(input)).size },
      dir, limitBytes, longestSide,
      cancel: new AbortController(),
      work: Promise.resolve(),
    };
    this.#jobs.set(id, job);
    this.#start(job, () => this.#check(job));
    return job.view;
  }

  list(): JobView[] {
    return [...this.#jobs.values()].map((job) => job.view);
  }

  get(id: string): JobView | undefined {
    return this.#jobs.get(id)?.view;
  }

  file(id: string): { path: string; view: JobView } | undefined {
    const job = this.#jobs.get(id);
    return job?.outputPath ? { path: job.outputPath, view: job.view } : undefined;
  }

  /** Goes ahead with a video the person was warned about. */
  confirm(id: string): boolean {
    const job = this.#jobs.get(id);
    if (job?.view.status !== 'needs-confirm') return false;
    job.idleSince = undefined;
    job.view.message = undefined;
    job.view.status = 'queued';
    this.#start(job, () => this.#encode(job));
    return true;
  }

  /** Stops the job if it is running and deletes its files. */
  async remove(id: string): Promise<boolean> {
    const job = this.#jobs.get(id);
    if (!job) return false;
    this.#jobs.delete(id);
    job.cancel.abort();
    await job.work;
    await rm(job.dir, { recursive: true, force: true });
    return true;
  }

  /** Clears jobs that have been sitting for an hour. */
  async sweep(now = Date.now()): Promise<void> {
    const old = [...this.#jobs.values()].filter((j) => j.idleSince !== undefined && now - j.idleSince >= KEEP_MS);
    await Promise.all(old.map((j) => this.remove(j.view.id)));
  }

  async close(): Promise<void> {
    await Promise.all([...this.#jobs.keys()].map((id) => this.remove(id)));
    await rm(this.#root, { recursive: true, force: true });
  }

  #start(job: Job, step: () => Promise<void>): void {
    job.work = step().catch((error: unknown) => {
      if (job.cancel.signal.aborted) return;
      this.#settle(job, 'failed', { message: explain(error) });
    });
  }

  #settle(job: Job, status: JobStatus, changes: Partial<JobView>): void {
    Object.assign(job.view, changes, { status });
    job.idleSince = Date.now();
  }

  async #check(job: Job): Promise<void> {
    const input = join(job.dir, 'input');
    const kind = await sniff(input);
    if (kind !== 'other') return this.#resize(job, kind);

    const info = await probeVideo(input, job.cancel.signal);
    const plan = planVideo(info, job.limitBytes);
    const limitMb = job.limitBytes / 1_000_000;
    if (plan.kind === 'keep') {
      return this.#settle(job, 'kept', { message: `Already under ${limitMb} MB and ready to send. Use the original.` });
    }
    if (plan.kind === 'impossible') {
      throw new UserError(`This video is too long for ${limitMb} MB. It needs at least ${plan.minimumMb} MB, or send it in WhatsApp as a Document.`);
    }
    job.video = { info, plan };
    if (plan.lowQuality) {
      const minutes = Math.round(info.durationSec / 60);
      return this.#settle(job, 'needs-confirm', {
        message: `At ${minutes} minutes, this will look blurry at ${limitMb} MB. For better quality, choose a larger size or send the original in WhatsApp as a Document.`,
      });
    }
    return this.#encode(job);
  }

  async #resize(job: Job, kind: ImageKind): Promise<void> {
    job.view.status = 'queued';
    await this.#images.run(job.cancel.signal, async () => {
      job.view.status = 'working';
      const image = await resizeImage({
        input: join(job.dir, 'input'), kind, workDir: job.dir, longestSide: job.longestSide, signal: job.cancel.signal,
      });
      await this.#finish(job, image.path, `${image.width} × ${image.height}`);
    });
  }

  async #encode(job: Job): Promise<void> {
    const { info, plan } = job.video!;
    job.view.status = 'queued';
    await this.#videos.run(job.cancel.signal, async () => {
      job.view.status = 'working';
      const output = join(job.dir, 'output.mp4');
      await encodeVideo({
        input: join(job.dir, 'input'), output, workDir: job.dir, info, plan,
        limitBytes: job.limitBytes, signal: job.cancel.signal,
        onProgress: (fraction) => { job.view.progress = fraction; },
      });
      await this.#finish(job, output, plan.label);
    });
  }

  async #finish(job: Job, path: string, detail: string): Promise<void> {
    const { size } = await stat(path);
    // The original copy is no longer needed, and can be very large.
    await rm(join(job.dir, 'input'), { force: true });
    job.outputPath = path;
    const stem = job.view.name.slice(0, job.view.name.length - extname(job.view.name).length);
    this.#settle(job, 'done', { progress: 1, outputBytes: size, detail, outputName: `${stem}-small${extname(path)}` });
  }
}

/** Runs a few tasks at a time and makes the rest wait their turn. */
class Lane {
  #free: number;
  readonly #waiting: (() => void)[] = [];

  constructor(size: number) {
    this.#free = size;
  }

  async run(signal: AbortSignal, task: () => Promise<void>): Promise<void> {
    if (this.#free > 0) this.#free--;
    else await this.#turn(signal);
    try {
      signal.throwIfAborted();
      await task();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free++;
    }
  }

  #turn(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const leave = () => {
        this.#waiting.splice(this.#waiting.indexOf(go), 1);
        reject(signal.reason);
      };
      const go = () => {
        signal.removeEventListener('abort', leave);
        resolve();
      };
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort', leave, { once: true });
      this.#waiting.push(go);
    });
  }
}

/** Keeps the last part of any path and drops characters that don't belong in a name. */
function cleanName(name: string): string {
  const last = name.split(/[/\\]/).pop() ?? '';
  const clean = last.replace(/\p{Cc}/gu, '').trim().slice(-200);
  return clean.replace(/^\.+/, '') === clean && clean ? clean : `file.${clean.replace(/^\.+/, '')}`;
}

function explain(error: unknown): string {
  if (error instanceof UserError) return error.message;
  const details = error instanceof CommandError ? error.stderr : String(error);
  if (meansDiskFull(details)) return new DiskFullError().message;
  console.error(error);
  return 'This file couldn’t be processed. The terminal has the details.';
}
