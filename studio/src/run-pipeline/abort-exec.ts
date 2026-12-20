import { execFile, type ExecFileOptions } from 'node:child_process';
import { RunCancelledError } from './cancellation-registry';

/**
 * Sprint 7 Task 6 (B6) — AbortSignal-aware execFile wrapper for FFmpeg/FFprobe.
 * Terminates the child process promptly on abort (SIGTERM -> SIGKILL fallback)
 * and rejects with RunCancelledError so retry loops never treat cancellation as
 * a transient provider failure.
 */
export function execFileWithAbort(
  file: string,
  args: string[],
  options: ExecFileOptions & { signal?: AbortSignal; graceMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const { signal, graceMs = 1500, ...execOpts } = options;
  if (signal?.aborted) {
    return Promise.reject(new RunCancelledError('Operation aborted before process start'));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const child = execFile(file, args, { ...execOpts, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      if (signal?.aborted) {
        reject(new RunCancelledError('Process aborted via AbortSignal'));
        return;
      }
      if (error) {
        reject(error);
        return;
      }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });

    const onAbort = () => {
      if (settled) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore if already exited.
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore.
        }
      }, graceMs);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Registers an idempotent abort callback (e.g., closing an open Chromium
 * HeadlessBrowser on cancellation) and returns an unsubscriber for `finally`.
 */
export function registerAbortCleanup(
  signal: AbortSignal | undefined,
  cleanup: () => void | Promise<unknown>,
): () => void {
  if (!signal) return () => {};
  let invoked = false;
  const runCleanup = () => {
    if (invoked) return;
    invoked = true;
    try {
      const result = cleanup();
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        void (result as Promise<unknown>).catch(() => undefined);
      }
    } catch {
      // Best-effort abort cleanup.
    }
  };
  if (signal.aborted) {
    runCleanup();
    return () => {};
  }
  signal.addEventListener('abort', runCleanup, { once: true });
  return () => {
    signal.removeEventListener('abort', runCleanup);
  };
}
