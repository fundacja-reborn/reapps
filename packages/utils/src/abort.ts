/**
 * Settle with `work`, or reject with the signal's reason as soon as `signal`
 * aborts - even when what `work` waits on ignores the signal.
 *
 * Why: in the native shells Capacitor replaces `fetch`, and POST / PUT / PATCH
 * / DELETE go to its native HTTP plugin without the signal and without any
 * timeout. An aborted (timed out) request there never settles: with a VPN
 * whose tunnel has no upstream (Proton with airplane mode on) sync kept
 * spinning for good. GET / HEAD go through the webview's own fetch and stop on
 * the signal anyway.
 *
 * The work itself is not cancelled; whatever it ends with later is dropped.
 * Callers must be fine with that - the sync endpoints are idempotent, so a
 * write that still lands after the timeout is safe to send again.
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    work.catch(() => {
      // The work's own outcome no longer matters; keep it from surfacing as unhandled.
    });
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}
