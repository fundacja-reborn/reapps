import { describe, expect, it } from 'vitest';
import { untilAborted } from './abort';

/** Work that never settles: what Capacitor's native POST does after an abort. */
const never = () =>
  new Promise<string>(() => {
    /* never settles */
  });

describe('untilAborted', () => {
  it('settles with the work when the signal does not abort', async () => {
    const controller = new AbortController();
    await expect(untilAborted(Promise.resolve('ok'), controller.signal)).resolves.toBe('ok');
    await expect(untilAborted(Promise.reject(new Error('boom')), controller.signal)).rejects.toThrow(
      'boom'
    );
  });

  it('rejects with the reason when the signal aborts, even if the work ignores it', async () => {
    const controller = new AbortController();
    const pending = untilAborted(never(), controller.signal);
    controller.abort(new DOMException('signal timed out', 'TimeoutError'));
    await expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('rejects at once for a signal that is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(untilAborted(never(), controller.signal)).rejects.toMatchObject({
      name: 'AbortError'
    });
  });

  it('times out with AbortSignal.timeout', async () => {
    await expect(untilAborted(never(), AbortSignal.timeout(10))).rejects.toMatchObject({
      name: 'TimeoutError'
    });
  });

  it('passes the work through without a signal', async () => {
    await expect(untilAborted(Promise.resolve(1), undefined)).resolves.toBe(1);
  });
});
