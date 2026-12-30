import { join } from 'node:path';
import sharp from 'sharp';
import { DiskFullError, freeBytes, meansDiskFull } from './disk.ts';
import { run, UserError } from './exec.ts';
import type { ImageKind } from './sniff.ts';

const NEARLY_FULL = 50_000_000;

export interface ResizeOptions {
  input: string;
  kind: ImageKind;
  workDir: string;
  longestSide: number;
  signal: AbortSignal;
}

export interface ResizedImage {
  path: string;
  width: number;
  height: number;
}

export async function resizeImage({ input, kind, workDir, longestSide, signal }: ResizeOptions): Promise<ResizedImage> {
  try {
    let source = input;
    if (kind === 'heif') {
      // sharp can't read iPhone photos, but macOS can.
      source = join(workDir, 'converted.jpg');
      await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', 'best', input, '--out', source], { signal });
    }

    // sharp leaves out EXIF, including location, unless asked to keep it.
    const image = sharp(source).autoOrient()
      .resize({ width: longestSide, height: longestSide, fit: 'inside', withoutEnlargement: true });

    const path = join(workDir, `output.${kind === 'png' || kind === 'webp' ? kind : 'jpg'}`);
    if (kind === 'png') image.png({ compressionLevel: 9 });
    else if (kind === 'webp') image.webp({ quality: 82 });
    else image.jpeg({ quality: 82, mozjpeg: true });

    const { width, height } = await image.toFile(path);
    signal.throwIfAborted();
    return { path, width, height };
  } catch (error) {
    if (signal.aborted) throw error;
    // sips doesn't say why it failed, so look for ourselves.
    if (meansDiskFull(error) || await freeBytes(workDir) < NEARLY_FULL) throw new DiskFullError();
    throw new UserError('This image can’t be read. It may be damaged.');
  }
}
