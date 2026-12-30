import { CommandError, run, UserError } from './exec.ts';
import type { VideoInfo } from './plan.ts';

/**
 * Real video files only. Playlist formats are left out because they can make
 * ffmpeg open other files or web addresses.
 */
export const SAFE_INPUT = ['-format_whitelist', 'mov,matroska,webm,avi,mpegts,mpeg,mpegvideo,flv,asf,ogg,gif'];

interface Stream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  avg_frame_rate?: string;
  color_transfer?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
}

interface Probe {
  streams?: Stream[];
  format?: { format_name?: string; duration?: string; size?: string; tags?: { major_brand?: string } };
}

const HDR_TRANSFERS = ['arib-std-b67', 'smpte2084'];

export async function probeVideo(path: string, signal?: AbortSignal): Promise<VideoInfo> {
  const unreadable = new UserError('This file can’t be read as a video or image.');
  let probe: Probe;
  try {
    const args = ['-v', 'error', ...SAFE_INPUT, '-print_format', 'json', '-show_format', '-show_streams', path];
    probe = JSON.parse(await run('ffprobe', args, { signal })) as Probe;
  } catch (error) {
    if (error instanceof CommandError) throw unreadable;
    throw error;
  }

  const streams = probe.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video?.width || !video.height) throw unreadable;
  // Newer iPhones add a second, spatial track that ffmpeg can't name or decode.
  const audio = streams.find((s) => s.codec_type === 'audio' && s.codec_name && s.codec_name !== 'unknown');

  const durationSec = Number(probe.format?.duration ?? video.duration);
  if (!(durationSec > 0)) throw new UserError('This video doesn’t say how long it is, so it can’t be sized.');

  const rotation = video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0;
  const sideways = Math.abs(rotation) % 180 === 90;
  const stretchedWidth = Math.round(video.width * (ratio(video.sample_aspect_ratio, ':') || 1));

  return {
    durationSec,
    width: sideways ? video.height : stretchedWidth,
    height: sideways ? stretchedWidth : video.height,
    fps: ratio(video.avg_frame_rate, '/') || 30,
    videoCodec: video.codec_name ?? 'unknown',
    pixFmt: video.pix_fmt ?? 'unknown',
    hdr: HDR_TRANSFERS.includes(video.color_transfer ?? ''),
    audioCodec: audio?.codec_name ?? null,
    isMp4: (probe.format?.format_name ?? '').includes('mp4') && probe.format?.tags?.major_brand?.trim() !== 'qt',
    sizeBytes: Number(probe.format?.size ?? 0),
    videoIndex: video.index,
    audioIndex: audio?.index ?? null,
  };
}

function ratio(value: string | undefined, separator: string): number {
  const [top, bottom] = (value ?? '').split(separator).map(Number);
  return top && bottom ? top / bottom : 0;
}
