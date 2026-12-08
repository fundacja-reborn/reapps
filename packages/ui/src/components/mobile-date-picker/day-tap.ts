import { isSameDay, type DateValue } from '@internationalized/date';

/**
 * What a tap on a day in the phone date drawer does.
 *
 * - `select`: a new day - save it and close the drawer.
 * - `close`: the day that is already set. The calendar reports a tap on the
 *   selected day as "nothing selected"; the date stays and the drawer closes.
 * - `ignore`: a day outside `minValue` / `maxValue`. The calendar disables
 *   those days already; this keeps the drawer from saving one regardless.
 */
export type DayTap = { kind: 'select'; date: DateValue } | { kind: 'close' } | { kind: 'ignore' };

export function resolveDayTap(
	current: DateValue | undefined,
	next: DateValue | undefined,
	bounds: { minValue?: DateValue; maxValue?: DateValue } = {}
): DayTap {
	if (!next) return { kind: 'close' };
	if (current && isSameDay(current, next)) return { kind: 'close' };
	if (bounds.minValue && next.compare(bounds.minValue) < 0) return { kind: 'ignore' };
	if (bounds.maxValue && next.compare(bounds.maxValue) > 0) return { kind: 'ignore' };
	return { kind: 'select', date: next };
}
