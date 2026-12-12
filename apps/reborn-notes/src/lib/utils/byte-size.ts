import { intlLocale } from '@reborn/i18n';

const UNITS = ['byte', 'kilobyte', 'megabyte'] as const;

/**
 * A byte count for people in the UI language (`intlLocale`, Latin digits for
 * Arabic - guideline 12): "4 bytes" / "4 bajty" / "4 octets" below a kilobyte
 * (the long unit - the short one reads "4 byte" in English), then "1.5 kB",
 * "3 MB". Steps of 1024, one decimal from kilobytes up.
 */
export function formatByteSize(bytes: number, locale: unknown): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return new Intl.NumberFormat(intlLocale(locale), {
    style: 'unit',
    unit: UNITS[unit],
    unitDisplay: unit === 0 ? 'long' : 'short',
    maximumFractionDigits: unit === 0 ? 0 : 1
  }).format(value);
}
