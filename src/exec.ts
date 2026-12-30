import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** An error whose message is written for the person using the app. */
export class UserError extends Error {
  override name = 'UserError';
}

export class CommandError extends Error {
  override name = 'CommandError';
  readonly stderr: string;
  constructor(command: string, code: number | null, stderr: string) {
    super(`${command} exited with ${code}: ${stderr.trim().slice(-500)}`);
    this.stderr = stderr;
  }
}

interface RunOptions {
  signal?: AbortSignal;
  /** Called for each line of output as it arrives. The output is then not collected. */
  onLine?: (line: string) => void;
}

/** Runs a program without a shell and resolves with what it printed. */
export function run(command: string, args: string[], { signal, onLine }: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
    let stdout = '';
    let stderr = '';
    let failure: Error | undefined;

    if (onLine) createInterface({ input: child.stdout }).on('line', onLine);
    else child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-10_000); });

    // Wait for 'close' before settling, so the program has let go of its files.
    child.on('error', (error) => {
      failure = error;
      if (child.pid === undefined) reject(error);
    });
    child.on('close', (code) => {
      if (failure) reject(failure);
      else if (code === 0) resolve(stdout);
      else reject(new CommandError(command, code, stderr));
    });
  });
}
