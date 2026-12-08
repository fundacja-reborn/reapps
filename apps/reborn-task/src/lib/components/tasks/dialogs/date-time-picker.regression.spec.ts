import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Regression (2026-12-08): on an iPhone the due date field in the task details
 * opened nothing at phone width (portrait). The picker called showPicker() on
 * a hidden <input type="date">. WebKit on iOS - Safari, Chrome and the iOS
 * app's WKWebView alike - never implemented showPicker() for dates: its iOS
 * page client creates no date picker, and the call returns without an error
 * (https://bugs.webkit.org/show_bug.cgi?id=261703). Landscape worked because
 * wider than 768 px the desktop popover takes over.
 *
 * Phone widths now open the MobileDatePicker drawer from @reborn/ui on every
 * platform. The component pulls in the i18n and settings stores, so like the
 * other component regressions in this app these pin the wiring in the source;
 * what a tap in the drawer does is covered by resolveDayTap in @reborn/ui.
 */
const raw = readFileSync(resolve(__dirname, 'DateTimePicker.svelte'), 'utf-8');
// Comments explain the old bug in its own words; only code counts here.
const source = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '');
const scriptEnd = source.indexOf('</script>');
const script = source.slice(0, scriptEnd);
const markup = source.slice(scriptEnd);

/** The body of `function name(...) { ... }`, up to the next function. */
function fnBody(name: string): string {
	const start = script.indexOf(`function ${name}(`);
	expect(start, `function ${name} not found`).toBeGreaterThan(-1);
	const next = script.indexOf('\n\tfunction ', start + 1);
	return script.slice(start, next === -1 ? undefined : next);
}

/** The opening tag `<Name ... />` in the markup. */
function tag(name: string): string {
	const start = markup.indexOf(`<${name}`);
	expect(start, `<${name}> not found`).toBeGreaterThan(-1);
	return markup.slice(start, markup.indexOf('/>', start) + 2);
}

describe('DateTimePicker - date on phone widths (regression, iOS)', () => {
	it('never relies on a browser date picker (showPicker / hidden date input)', () => {
		expect(source).not.toMatch(/\.showPicker\s*\(/);
		expect(markup).not.toMatch(/<input\b[^>]*type="date"/);
	});

	it('chooses by width alone: the same drawer on iOS, Android and the web', () => {
		// No platform branch: the phone path may not depend on the browser engine.
		expect(script).not.toMatch(/userAgent|navigator\.platform|maxTouchPoints|Capacitor|getPlatform/);

		// {#if isMobile.matches} -> date drawer, {:else} -> desktop popover.
		const ifMobile = markup.indexOf('{#if isMobile.matches}');
		const drawer = markup.indexOf('<MobileDatePicker');
		const orElse = markup.indexOf('{:else}', ifMobile);
		const popover = markup.indexOf('<Popover ');
		expect(ifMobile).toBeGreaterThan(-1);
		expect(drawer).toBeGreaterThan(ifMobile);
		expect(orElse).toBeGreaterThan(drawer);
		expect(popover).toBeGreaterThan(orElse);
	});

	it('opens the date drawer from the phone trigger', () => {
		const trigger = fnBody('handleTriggerClick');
		expect(trigger).toMatch(/if \(isMobile\.matches\) \{\s*mobileDatePickerOpen = true;/);
		expect(tag('MobileDatePicker')).toMatch(/bind:open=\{mobileDatePickerOpen\}/);
	});

	it('saves a tapped day at once and keeps a set time (as the native picker did)', () => {
		expect(tag('MobileDatePicker')).toMatch(/onSelect=\{handleMobileDateSelect\}/);
		const select = fnBody('handleMobileDateSelect');
		expect(select).toMatch(/calendarValue = new CalendarDate\(date\.year, date\.month, date\.day\);/);
		expect(select).toMatch(/updateValue\(\);/);
		// The time stays as it was: hasTime / timeValue are the time drawer's to change.
		expect(select).not.toMatch(/hasTime|timeValue/);
	});

	it('keeps the picker rules: limits, first day of the week, language with 0-9 digits', () => {
		const drawer = tag('MobileDatePicker');
		expect(drawer).toMatch(/value=\{calendarValue\}/);
		expect(drawer).toMatch(/minValue=\{minDateValue\}/);
		expect(drawer).toMatch(/maxValue=\{maxDateValue\}/);
		expect(drawer).toMatch(/weekStartsOn=\{\$weekStartsOn\}/);
		expect(drawer).toMatch(/\{locale\}/);
		expect(script).toMatch(/let locale = \$derived\(intlLocale\(\$currentLanguage\)\);/);
	});
});
