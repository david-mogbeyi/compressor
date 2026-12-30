import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planVideo, type VideoInfo } from '../src/plan.ts';

const MB = 1_000_000;
const WHATSAPP = 64 * MB;

function info(overrides: Partial<VideoInfo> = {}): VideoInfo {
  return {
    durationSec: 60, width: 1920, height: 1080, fps: 30,
    videoCodec: 'h264', pixFmt: 'yuv420p', hdr: false, audioCodec: 'aac', isMp4: true,
    sizeBytes: 134 * MB, videoIndex: 0, audioIndex: 1, ...overrides,
  };
}

function encodePlan(overrides: Partial<VideoInfo> = {}, limit = WHATSAPP) {
  const plan = planVideo(info(overrides), limit);
  assert.equal(plan.kind, 'encode');
  return plan as Extract<typeof plan, { kind: 'encode' }>;
}

test('picks a resolution to suit the length', () => {
  assert.equal(encodePlan({ durationSec: 60 }).label, '1080p');
  assert.equal(encodePlan({ durationSec: 300, sizeBytes: 600 * MB }).label, '720p');
  assert.equal(encodePlan({ durationSec: 600, sizeBytes: 1200 * MB }).label, '480p');
});

test('flags long videos that would look bad', () => {
  assert.equal(encodePlan({ durationSec: 600, sizeBytes: 1200 * MB }).lowQuality, false);
  assert.equal(encodePlan({ durationSec: 1800, sizeBytes: 3000 * MB }).lowQuality, true);
});

test('refuses impossible sizes and says what would work', () => {
  const tooLong = info({ durationSec: 36_000, sizeBytes: 9000 * MB });
  const plan = planVideo(tooLong, WHATSAPP);
  assert.equal(plan.kind, 'impossible');
  if (plan.kind !== 'impossible') return;
  assert.equal(planVideo(tooLong, plan.minimumMb * MB).kind, 'encode');
  assert.equal(planVideo(tooLong, (plan.minimumMb - 2) * MB).kind, 'impossible');
});

test('keeps portrait video portrait', () => {
  const plan = encodePlan({ width: 1080, height: 1920, durationSec: 300, sizeBytes: 600 * MB });
  assert.deepEqual([plan.width, plan.height, plan.label], [720, 1280, '720p']);
});

test('never enlarges', () => {
  const plan = encodePlan({ width: 640, height: 360 });
  assert.deepEqual([plan.width, plan.height], [640, 360]);
});

test('rounds odd sizes down to even ones', () => {
  const plan = encodePlan({ width: 641, height: 361 });
  assert.deepEqual([plan.width, plan.height], [640, 360]);
});

test('leaves a video alone only when WhatsApp can already take it', () => {
  const small = { sizeBytes: 20 * MB };
  assert.equal(planVideo(info(small), WHATSAPP).kind, 'keep');
  assert.equal(planVideo(info({ ...small, audioCodec: null }), WHATSAPP).kind, 'keep');
  assert.equal(planVideo(info({ ...small, videoCodec: 'hevc' }), WHATSAPP).kind, 'encode');
  assert.equal(planVideo(info({ ...small, hdr: true }), WHATSAPP).kind, 'encode');
  assert.equal(planVideo(info({ ...small, isMp4: false }), WHATSAPP).kind, 'encode');
  assert.equal(planVideo(info({ ...small, audioCodec: 'opus' }), WHATSAPP).kind, 'encode');
});

test('does not pad a small video out to the limit', () => {
  const plan = encodePlan({ sizeBytes: 5 * MB, isMp4: false });
  assert.ok((plan.videoBitrate * 60) / 8 <= 5 * MB);
});

test('planned size always fits under the limit', () => {
  for (const durationSec of [1, 30, 95, 300, 900, 1500]) {
    for (const limit of [16 * MB, WHATSAPP, 200 * MB]) {
      const plan = planVideo(info({ durationSec, sizeBytes: 5000 * MB }), limit);
      if (plan.kind !== 'encode') continue;
      assert.ok(((plan.videoBitrate + plan.audioBitrate) * durationSec) / 8 < limit);
    }
  }
});
