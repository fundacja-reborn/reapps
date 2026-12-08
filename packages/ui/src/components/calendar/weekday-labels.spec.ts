import { describe, it, expect } from 'vitest';
import { SUPPORTED_LOCALES, intlLocale } from '@reborn/i18n/config';
import { calendarWeekdayFormat, calendarWeekdayLabel } from './weekday-labels';

/** The header row a calendar shows in `locale`, Sunday first (what bits-ui formats). */
function headerRow(locale: string): string[] {
	const format = calendarWeekdayFormat(locale);
	const formatter = new Intl.DateTimeFormat(locale, { weekday: format });
	// 2026-12-06 is a Sunday
	return Array.from({ length: 7 }, (_, i) =>
		calendarWeekdayLabel(formatter.format(new Date(2026, 11, 6 + i)), format)
	);
}

describe('calendar weekday labels', () => {
	it.each(SUPPORTED_LOCALES.map((locale) => intlLocale(locale)))(
		'names seven different days in %s',
		(locale) => {
			const row = headerRow(locale);
			expect(row.every((label) => label.trim().length > 0)).toBe(true);
			expect(new Set(row).size).toBe(7);
		}
	);

	it('gives Arabic the one-letter names, not seven times the article "ال"', () => {
		expect(calendarWeekdayFormat('ar')).toBe('narrow');
		expect(calendarWeekdayFormat('ar-u-nu-latn')).toBe('narrow');
		expect(headerRow('ar-u-nu-latn')).toEqual(['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س']);
	});

	it('keeps two letters of the short name in the other languages', () => {
		expect(calendarWeekdayFormat('en')).toBe('short');
		expect(calendarWeekdayFormat(undefined)).toBe('short');
		expect(headerRow('en')).toEqual(['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']);
	});

	it('shows a narrow or long name whole', () => {
		expect(calendarWeekdayLabel('Monday', 'long')).toBe('Monday');
		expect(calendarWeekdayLabel('ن', 'narrow')).toBe('ن');
	});
});
