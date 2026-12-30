export interface VideoInfo {
  durationSec: number;
  /** Size as displayed, after any rotation stored in the file. */
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  pixFmt: string;
  hdr: boolean;
  audioCodec: string | null;
  isMp4: boolean;
  sizeBytes: number;
  videoIndex: number;
  audioIndex: number | null;
}

export interface EncodePlan {
  kind: 'encode';
  videoBitrate: number;
  audioBitrate: number;
  width: number;
  height: number;
  label: string;
  lowQuality: boolean;
}

export type VideoPlan = { kind: 'keep' } | { kind: 'impossible'; minimumMb: number } | EncodePlan;

/** Aim below the limit: 60 MB for WhatsApp's 64 MB. */
export const AIM = 0.9375;
/** Share of the file left after the MP4 container's own bookkeeping. */
const PAYLOAD = 0.98;

const LOW_QUALITY = 400_000;
const LOWEST_VIDEO = 100_000;
const AUDIO = 128_000;
const AUDIO_WHEN_TIGHT = 64_000;

/** `minimum` is the bitrate at which a resolution is worth using, `ceiling` where extra bits stop showing. */
const TIERS = [
  { shortSide: 1080, minimum: 3_000_000, ceiling: 6_000_000 },
  { shortSide: 720, minimum: 1_200_000, ceiling: 3_500_000 },
  { shortSide: 480, minimum: 0, ceiling: 1_800_000 },
] as const;

export function planVideo(info: VideoInfo, limitBytes: number): VideoPlan {
  if (info.sizeBytes <= limitBytes && isWhatsAppFriendly(info)) return { kind: 'keep' };

  const total = (limitBytes * AIM * PAYLOAD * 8) / info.durationSec;
  const audioBitrate = info.audioIndex === null ? 0 : total >= 700_000 ? AUDIO : AUDIO_WHEN_TIGHT;
  const budget = total - audioBitrate;

  if (budget < LOWEST_VIDEO) {
    const bytes = ((LOWEST_VIDEO + audioBitrate) * info.durationSec) / 8 / PAYLOAD / AIM;
    return { kind: 'impossible', minimumMb: Math.ceil(bytes / 1_000_000) };
  }

  const motion = info.fps > 31 ? 1.5 : 1;
  const tier = TIERS.find((t) => budget >= t.minimum * motion) ?? TIERS[2];

  // Spending more bits than the original had only makes the file bigger.
  // Newer codecs pack more into each bit, so H.264 needs extra to match them.
  const sourceBitrate = (info.sizeBytes * 8) / info.durationSec;
  const sourceCap = info.videoCodec === 'h264' ? sourceBitrate : sourceBitrate * 1.5;
  const videoBitrate = Math.floor(Math.max(LOWEST_VIDEO, Math.min(budget, tier.ceiling * motion, sourceCap)));

  const scale = Math.min(1, tier.shortSide / Math.min(info.width, info.height));
  const width = even(info.width * scale);
  const height = even(info.height * scale);

  return {
    kind: 'encode',
    videoBitrate,
    audioBitrate,
    width,
    height,
    label: `${Math.min(width, height)}p`,
    lowQuality: budget < LOW_QUALITY,
  };
}

function isWhatsAppFriendly(info: VideoInfo): boolean {
  return info.isMp4 && !info.hdr && info.videoCodec === 'h264' && info.pixFmt === 'yuv420p'
    && (info.audioCodec === null || info.audioCodec === 'aac');
}

/** H.264 needs even dimensions. The small nudge absorbs floating-point error. */
function even(n: number): number {
  return Math.max(2, Math.floor((n + 0.001) / 2) * 2);
}
