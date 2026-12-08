<script lang="ts">
	/**
	 * Date picker for phone widths: a bottom drawer with the app's calendar.
	 * A tap on a day saves it and closes the drawer; Cancel or a swipe down
	 * leaves the date as it was.
	 *
	 * It replaces the browser's own picker opened with `showPicker()` on a
	 * hidden <input type="date">: WebKit on iOS (Safari, the iOS app's
	 * WKWebView) never implemented `showPicker()` for date inputs and returns
	 * without an error (https://bugs.webkit.org/show_bug.cgi?id=261703), so
	 * on an iPhone the date field opened nothing. The drawer is the same on
	 * Android, iOS and the web, in the app's language and with the first day
	 * of the week from Settings. The time keeps its own drawer
	 * (MobileTimePicker).
	 */
	import { Drawer as DrawerPrimitive } from 'vaul-svelte';
	import { Calendar as CalendarPrimitive } from 'bits-ui';
	import { getLocalTimeZone, today, type DateValue } from '@internationalized/date';
	import DrawerContent from '../drawer/drawer-content.svelte';
	import DrawerHeader from '../drawer/drawer-header.svelte';
	import DrawerTitle from '../drawer/drawer-title.svelte';
	import DrawerFooter from '../drawer/drawer-footer.svelte';
	import Button from '../button/button.svelte';
	import * as Calendar from '../calendar/index.js';
	import { calendarWeekdayFormat, calendarWeekdayLabel } from '../calendar/weekday-labels';
	import { resolveDayTap } from './day-tap';

	type WeekStart = 0 | 1 | 2 | 3 | 4 | 5 | 6;

	let {
		open = $bindable(false),
		value,
		minValue,
		maxValue,
		locale,
		weekStartsOn,
		title = 'Select date',
		cancelLabel = 'Cancel',
		onSelect,
		onCancel
	} = $props<{
		open?: boolean;
		/** The date set now, if any: shown as selected, and its month opens. */
		value?: DateValue;
		minValue?: DateValue;
		maxValue?: DateValue;
		/** BCP 47 tag for month and day names (pass `intlLocale(...)`: 0-9 digits in Arabic). */
		locale?: string;
		/** 0 = Sunday ... 6 = Saturday. */
		weekStartsOn?: WeekStart;
		title?: string;
		cancelLabel?: string;
		/** A new day was tapped. The drawer closes by itself. */
		onSelect?: (date: DateValue) => void;
		onCancel?: () => void;
	}>();

	// The day shown as selected and the month on screen, both taken when the
	// drawer opens. A tap does not change `selected`: the drawer closes on it.
	let selected = $state<DateValue | undefined>();
	let placeholder = $state<DateValue>(today(getLocalTimeZone()));
	let weekdayFormat = $derived(calendarWeekdayFormat(locale));

	// Before render, so the drawer never slides in on the month of the last visit.
	$effect.pre(() => {
		if (open) {
			selected = value;
			placeholder = value ?? today(getLocalTimeZone());
		}
	});

	function handleDayTap(next: DateValue | undefined) {
		const tap = resolveDayTap(selected, next, { minValue, maxValue });
		if (tap.kind === 'ignore') return;
		open = false;
		if (tap.kind === 'select') onSelect?.(tap.date);
	}

	function handleCancel() {
		onCancel?.();
		open = false;
	}

	function handleOpenChange(newOpen: boolean) {
		if (!newOpen && open) {
			// Swipe down, a tap on the backdrop or Escape = cancel
			onCancel?.();
		}
		open = newOpen;
	}
</script>

<DrawerPrimitive.Root bind:open onOpenChange={handleOpenChange} shouldScaleBackground={false}>
	<DrawerContent class="mx-auto max-w-sm">
		<DrawerHeader class="text-center">
			<DrawerTitle class="text-base">{title}</DrawerTitle>
		</DrawerHeader>

		<CalendarPrimitive.Root
			type="single"
			bind:value={() => selected, handleDayTap}
			bind:placeholder
			{minValue}
			{maxValue}
			{locale}
			{weekStartsOn}
			{weekdayFormat}
			fixedWeeks
			class="mx-auto px-4"
		>
			{#snippet children({ months, weekdays })}
				<Calendar.Header>
					<Calendar.PrevButton class="size-10" />
					<Calendar.Heading class="text-base" />
					<Calendar.NextButton class="size-10" />
				</Calendar.Header>
				<Calendar.Months class="mt-2">
					{#each months as month (month)}
						<Calendar.Grid>
							<Calendar.GridHead>
								<Calendar.GridRow class="flex">
									{#each weekdays as weekday, i (i)}
										<Calendar.HeadCell class="w-10 text-sm min-[360px]:w-11">
											{calendarWeekdayLabel(weekday, weekdayFormat)}
										</Calendar.HeadCell>
									{/each}
								</Calendar.GridRow>
							</Calendar.GridHead>
							<Calendar.GridBody>
								{#each month.weeks as weekDates (weekDates)}
									<Calendar.GridRow class="mt-1 w-full">
										{#each weekDates as date (date)}
											<Calendar.Cell {date} month={month.value} class="size-10 min-[360px]:size-11">
												<Calendar.Day class="size-10 text-base min-[360px]:size-11" />
											</Calendar.Cell>
										{/each}
									</Calendar.GridRow>
								{/each}
							</Calendar.GridBody>
						</Calendar.Grid>
					{/each}
				</Calendar.Months>
			{/snippet}
		</CalendarPrimitive.Root>

		<DrawerFooter class="px-6 pb-8">
			<Button variant="outline" class="w-full" onclick={handleCancel}>
				{cancelLabel}
			</Button>
		</DrawerFooter>
	</DrawerContent>
</DrawerPrimitive.Root>
