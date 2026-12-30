import { statfs } from 'node:fs/promises';
import { UserError } from './exec.ts';

export class DiskFullError extends UserError {
  constructor() {
    super('Your Mac’s disk is full. Free up some space and try again.');
  }
}

export async function freeBytes(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}

/** Whether an error, or what a program printed, means the disk ran out of space. */
export function meansDiskFull(details: unknown): boolean {
  return /ENOSPC|no space left/i.test(String(details));
}
