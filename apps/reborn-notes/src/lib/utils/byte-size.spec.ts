import { describe, it, expect } from 'vitest';
import { formatByteSize } from './byte-size';

describe('formatByteSize', () => {
  it('whole bytes below a kilobyte, as words with the plural of the language', () => {
    expect(formatByteSize(1, 'en')).toBe('1 byte');
    expect(formatByteSize(4, 'en')).toBe('4 bytes');
    expect(formatByteSize(4, 'pl')).toBe('4 bajty');
    expect(formatByteSize(5, 'pl')).toBe('5 bajtów');
    expect(formatByteSize(4, 'fr')).toBe('4\u00a0octets'); // no-break space
    expect(formatByteSize(-5, 'en')).toBe('0 bytes');
  });

  it('steps of 1024 with one decimal, separator from the UI language', () => {
    expect(formatByteSize(1536, 'en')).toBe('1.5 kB');
    expect(formatByteSize(1536, 'pl')).toBe('1,5 kB');
    expect(formatByteSize(3 * 1024 * 1024, 'de')).toBe('3 MB');
  });

  it('Latin digits for Arabic (guideline 12)', () => {
    expect(formatByteSize(1536, 'ar')).toMatch(/1[.,٫]5/);
    expect(formatByteSize(1536, 'ar')).not.toMatch(/[٠-٩]/);
  });
});
