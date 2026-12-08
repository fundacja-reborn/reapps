/**
 * Day names in a calendar's header row.
 *
 * Most languages read well as the first two letters of the short name
 * (Mo Tu We, pn wt śr). Every short Arabic day name starts with the article
 * "ال", so two letters gave seven identical "ال" labels. Arabic takes the
 * one-letter narrow names instead (ح ن ث ر خ ج س), the way Arabic calendars
 * print them.
 */
export type CalendarWeekdayFormat = 'short' | 'narrow';

/** The `weekdayFormat` a calendar asks for in `locale` (a BCP 47 tag). */
export function calendarWeekdayFormat(locale: string | undefined): CalendarWeekdayFormat {
	return locale?.split('-')[0] === 'ar' ? 'narrow' : 'short';
}

/** The header label for one day name formatted with `format`. */
export function calendarWeekdayLabel(weekday: string, format: string | undefined): string {
	return format === 'short' ? weekday.slice(0, 2) : weekday;
}
