/**
 * The earliest day the due date picker offers (its `minDate`): today on the
 * user's clock, as `YYYY-MM-DD`.
 *
 * Not `new Date().toISOString().split('T')[0]`, which is the UTC day: west of
 * UTC that is already tomorrow in the evening, so today was greyed out (New
 * York after 19:00), and east of UTC it is still yesterday just after midnight.
 */
export function earliestDueDate(now: Date = new Date()): string {
	const y = String(now.getFullYear()).padStart(4, '0');
	const m = String(now.getMonth() + 1).padStart(2, '0');
	const d = String(now.getDate()).padStart(2, '0');
	return `${y}-${m}-${d}`;
}
