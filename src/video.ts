import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { run, UserError } from './exec.ts';
import { AIM, type EncodePlan, type VideoInfo } from './plan.ts';
import { SAFE_INPUT } from './probe.ts';

const MAX_ATTEMPTS = 3;
/** The first pass only measures the video, so it takes less of the time. */
const FIRST_PASS_SHARE = 0.35;

export interface EncodeOptions {
  input: string;
  output: string;
  /** Holds ffmpeg's notes between the two passes. */
  workDir: string;
  info: VideoInfo;
  plan: EncodePlan;
  limitBytes: number;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

/** Encodes to MP4, trying again with fewer bits if the result is over the limit. */
export async function encodeVideo(options: EncodeOptions): Promise<void> {
  const { output, limitBytes, plan } = options;
  let best = 0;
  const onProgress = (fraction: number) => {
    best = Math.max(best, Math.min(1, fraction));
    options.onProgress(best);
  };

  let videoBitrate = plan.videoBitrate;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    await twoPass({ ...options, onProgress }, videoBitrate);
    const { size } = await stat(output);
    if (size <= limitBytes) return;
    videoBitrate = Math.floor(videoBitrate * ((limitBytes * AIM) / size) * 0.95);
  }
  throw new UserError('This video couldn’t be made small enough. Try a larger size.');
}

async function twoPass(options: EncodeOptions, videoBitrate: number): Promise<void> {
  const { input, output, workDir, info, plan, signal, onProgress } = options;

  const common = [
    '-nostdin', '-y', '-loglevel', 'error', '-progress', 'pipe:1',
    ...SAFE_INPUT, '-i', input,
    '-map', `0:${info.videoIndex}`,
    '-vf', filters(info, plan),
    '-fpsmax', '60',
    '-c:v', 'libx264', '-preset', 'medium', '-b:v', String(videoBitrate),
    '-passlogfile', join(workDir, 'pass'),
  ];
  const audio = info.audioIndex === null
    ? ['-an']
    : ['-map', `0:${info.audioIndex}`, '-c:a', 'aac', '-b:a', String(plan.audioBitrate), '-ac', '2', '-ar', '48000'];

  const report = (from: number, share: number) => (line: string) => {
    const [key, value] = line.split('=');
    if (key !== 'out_time_us') return;
    const done = Number(value) / 1_000_000 / info.durationSec;
    if (done >= 0) onProgress(from + share * Math.min(1, done));
  };

  await run('ffmpeg', [...common, '-pass', '1', '-an', '-f', 'null', '/dev/null'],
    { signal, onLine: report(0, FIRST_PASS_SHARE) });
  await run('ffmpeg', [
    ...common, '-pass', '2', ...audio,
    // Drops the location and device details phones store in videos.
    '-map_metadata', '-1', '-map_chapters', '-1',
    '-movflags', '+faststart', '-f', 'mp4', output,
  ], { signal, onLine: report(FIRST_PASS_SHARE, 1 - FIRST_PASS_SHARE) });
}

function filters(info: VideoInfo, plan: EncodePlan): string {
  // Some cameras record "full range" colour, which many players show wrongly in H.264.
  const toNormalColour = info.hdr ? ':out_color_matrix=bt709:out_primaries=bt709:out_transfer=bt709' : '';
  return `scale=${plan.width}:${plan.height}${toNormalColour}:out_range=tv,setsar=1,format=yuv420p`;
}
