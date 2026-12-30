import { open } from 'node:fs/promises';

export type ImageKind = 'jpeg' | 'png' | 'webp' | 'heif';

const HEIF_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'mif1', 'msf1', 'avif'];

/** Recognises images by their first bytes, since file names can be wrong. */
export async function sniff(path: string): Promise<ImageKind | 'other'> {
  const file = await open(path);
  try {
    const { buffer } = await file.read(Buffer.alloc(12), 0, 12, 0);
    const text = buffer.toString('latin1');
    if (text.startsWith('\xff\xd8\xff')) return 'jpeg';
    if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
    if (text.startsWith('RIFF') && text.endsWith('WEBP')) return 'webp';
    if (text.slice(4, 8) === 'ftyp' && HEIF_BRANDS.includes(text.slice(8))) return 'heif';
    return 'other';
  } finally {
    await file.close();
  }
}
