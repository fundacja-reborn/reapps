<script lang="ts">
	import { 
		Button, 
		cn, 
		Label, 
		Popover, 
		PopoverContent, 
		PopoverTrigger, 
		Calendar, 
		Checkbox,
		IsMobile,
		TimeFieldInput,
		MobileTimePicker,
		MobileDatePicker
	} from '@reborn/ui';
	import { CalendarIcon, Clock, X } from '@lucide/svelte';
	import { createLogger, formatDateWithSetting } from '@reborn/utils';
	import { intlLocale } from '@reborn/i18n';
	import { t } from '$lib/stores/i18n.store';
	import { dateFormat, timeFormat, currentLanguage, weekStartsOn } from '$lib/stores/app-settings.store';
	import { formatSettingsDateTime } from '$lib/services/task-formatting.service';
	import { suggestedTaskTime } from '$lib/utils/suggested-time';
	import { dateOnlyDueDate, dueDateLocal } from '$lib/utils/due-day';
	import { 
		type DateValue, 
		getLocalTimeZone,
		parseDate,
		CalendarDate,
		Time
	} from '@internationalized/date';

	const logger = createLogger('DateTimePicker');

	// Props
	let {
		value = $bindable<string | undefined>(),
		hasTime = $bindable(false),
		minDate,
		maxDate,
		disabled = false,
		placeholder,
		class: className = '',
		variant = 'default',
		onChange,
		onConfirm
	}: {
		value?: string;
		hasTime?: boolean;
		minDate?: string;
		maxDate?: string;
		disabled?: boolean;
		placeholder?: string;
		class?: string;
		variant?: 'default' | 'ghost';
		onChange?: (value: string | null, hasTime: boolean) => void;
		onConfirm?: () => void;
	} = $props();

	// State
	const isMobile = new IsMobile();
	let popoverOpen = $state(false);
	let isConfirming = $state(false);
	let timeValue = $state<Time>(new Time(0, 0));
	let calendarValue = $state<DateValue | undefined>();
	let showTimeCheckbox = $state(false);
	
	// Temporary values for the desktop popover
	let tempCalendarValue = $state<DateValue | undefined>();
	let tempTimeValue = $state<Time>(new Time(0, 0));
	let tempShowTimeCheckbox = $state(false);
	// The user set the time in this popover: a new day no longer re-proposes it.
	let tempTimeTouched = false;
	
	// Mobile: date drawer (MobileDatePicker) state
	let mobileDatePickerOpen = $state(false);

	// Mobile: Custom time picker drawer state
	let mobileTimePickerOpen = $state(false);
	// Proposed time in the drawer, taken when it opens (see suggestedTaskTime).
	let mobileSuggestedTime = $state(suggestedTaskTime(undefined));
	
	// Derived hourCycle from user settings
	let hourCycle = $derived(($timeFormat === '12h' ? 12 : 24) as 12 | 24);
	// Through intlLocale: 0-9 digits in Arabic (calendar heading, time field)
	let locale = $derived(intlLocale($currentLanguage));

	// Prevent parent blur when interacting with popover
	let containerRef = $state<HTMLDivElement>();

	// Track previous value to avoid reactive loops
	let previousValue = $state<string | undefined>();

	// Parse value when it changes (from outside)
	$effect(() => {
		if (value === previousValue) return;
		previousValue = value;
		
		if (value) {
			try {
				// Without a time the value is a calendar day stored as midnight UTC:
				// read with the local clock it is the day before west of UTC, and
				// saving the picker again moved the task one more day back.
				const date = dueDateLocal(value, hasTime);
				calendarValue = new CalendarDate(
					date.getFullYear(),
					date.getMonth() + 1,
					date.getDate()
				);
				if (hasTime) {
					timeValue = new Time(date.getHours(), date.getMinutes());
				} else {
					timeValue = new Time(0, 0);
				}
				showTimeCheckbox = hasTime;
			} catch (e: unknown) {
				logger.error('Failed to parse date:', value, e);
				calendarValue = undefined;
				timeValue = new Time(0, 0);
				showTimeCheckbox = false;
			}
		} else {
			calendarValue = undefined;
			timeValue = new Time(0, 0);
			showTimeCheckbox = false;
		}
	});

	// Copy main → temp when popover opens (desktop)
	$effect(() => {
		if (popoverOpen) {
			tempCalendarValue = calendarValue;
			// No time yet: propose one (9:30, or the next full hour today)
			tempTimeValue = hasTime
				? new Time(timeValue.hour, timeValue.minute)
				: suggestedTime(calendarValue);
			tempShowTimeCheckbox = showTimeCheckbox;
			tempTimeTouched = false;
		}
	});

	// Update value when calendar or time changes
	function updateValue() {
		if (!calendarValue) {
			const newValue = undefined;
			value = newValue;
			previousValue = newValue;
			onChange?.(null, hasTime);
			return;
		}

		try {
			const jsDate = calendarValue.toDate(getLocalTimeZone());
			let newValue: string;
			
			if (hasTime && timeValue) {
				jsDate.setHours(timeValue.hour, timeValue.minute, 0, 0);
				newValue = jsDate.toISOString();
			} else {
				newValue = dateOnlyDueDate(jsDate);
			}

			value = newValue;
			previousValue = newValue;
			onChange?.(newValue, hasTime);
		} catch (e: unknown) {
			logger.error('Failed to create date:', e);
		}
	}

	/** The proposed time for `day` as a `Time` (see suggestedTaskTime). */
	function suggestedTime(day: DateValue | undefined): Time {
		const { hour, minute } = suggestedTaskTime(day);
		return new Time(hour, minute);
	}

	// Handle calendar change - always writes to temp state
	function handleCalendarChange(newValue: DateValue | undefined) {
		tempCalendarValue = newValue;
		// A proposal the user has not changed follows the day (today: next full hour).
		if (!hasTime && !tempTimeTouched) tempTimeValue = suggestedTime(newValue);
	}

	// Handle time change from TimeFieldInput - always writes to temp state
	function handleTimeChange(newTime: Time | undefined) {
		if (!newTime) return;
		// Skip if time hasn't actually changed
		if (tempTimeValue.hour === newTime.hour && tempTimeValue.minute === newTime.minute) return;
		tempTimeValue = newTime;
		tempTimeTouched = true;
	}

	// Handle time checkbox change - always writes to temp state
	function handleTimeCheckboxChange(checked: boolean) {
		tempShowTimeCheckbox = checked;
	}

	// Clear selection - immediate (destructive action)
	function clearSelection() {
		calendarValue = undefined;
		timeValue = new Time(0, 0);
		hasTime = false;
		showTimeCheckbox = false;
		value = undefined;
		previousValue = undefined;
		onChange?.(null, false);
		popoverOpen = false;
	}

	// Get display text
	function getDisplayText(): string {
		if (!calendarValue) {
			return placeholder || $t('task.fields.select_date');
		}
		
		try {
			const jsDate = calendarValue.toDate(getLocalTimeZone());
			
			if (hasTime && timeValue) {
				jsDate.setHours(timeValue.hour, timeValue.minute);
				return formatSettingsDateTime(jsDate, $dateFormat, $timeFormat, locale);
			}
			
			return formatDateWithSetting(jsDate, $dateFormat);
		} catch {
			return calendarValue.toString();
		}
	}

	// Convert min/max dates to DateValue
	let minDateValue = $derived(minDate ? parseDate(minDate) : undefined);
	let maxDateValue = $derived(maxDate ? parseDate(maxDate) : undefined);
	
	// Handle focus/blur for inline editing compatibility
	function handleContainerBlur(e: FocusEvent) {
		const relatedTarget = e.relatedTarget as HTMLElement;
		if (containerRef && containerRef.contains(relatedTarget)) {
			e.stopPropagation();
			e.preventDefault();
		}
	}
	
	function handleContainerFocus(e: FocusEvent) {
		e.stopPropagation();
	}
	
	// Handle trigger click - mobile opens the date drawer, desktop toggles popover.
	// Not showPicker() on a hidden <input type="date">: WebKit on iOS never
	// implemented it for dates and returns without an error (webkit.org/b/261703),
	// so on an iPhone (app, Safari, Chrome) the field opened nothing (2026-12-08).
	function handleTriggerClick() {
		if (isMobile.matches) {
			mobileDatePickerOpen = true;
		} else {
			popoverOpen = !popoverOpen;
		}
	}
	
	// Desktop: Popover confirm - commit temp → main + save
	function handlePopoverConfirm() {
		isConfirming = true;
		calendarValue = tempCalendarValue;
		timeValue = new Time(tempTimeValue.hour, tempTimeValue.minute);
		hasTime = tempShowTimeCheckbox;
		showTimeCheckbox = tempShowTimeCheckbox;
		updateValue();
		popoverOpen = false;
		onConfirm?.();
		// Reset flag after popover close is processed
		requestAnimationFrame(() => { isConfirming = false; });
	}
	
	// Desktop: Popover cancel - revert temp, close
	function handlePopoverCancel() {
		tempCalendarValue = calendarValue;
		tempTimeValue = new Time(timeValue.hour, timeValue.minute);
		tempShowTimeCheckbox = showTimeCheckbox;
		popoverOpen = false;
	}
	
	// Desktop: Popover open change - click-outside / Escape = cancel
	function handlePopoverOpenChange(open: boolean) {
		if (!open && !isConfirming) {
			// Closing without confirming = cancel
			tempCalendarValue = calendarValue;
			tempTimeValue = new Time(timeValue.hour, timeValue.minute);
			tempShowTimeCheckbox = showTimeCheckbox;
		}
		popoverOpen = open;
	}
	
	// Mobile: a day tapped in the date drawer is saved at once (a set time stays)
	function handleMobileDateSelect(date: DateValue) {
		calendarValue = new CalendarDate(date.year, date.month, date.day);
		updateValue();
	}

	// Mobile: Open custom time picker drawer
	// Replaces native <input type="time"> showPicker() which has a Chromium bug:
	// Chrome Android 147+ always shows "Clear" button regardless of `required` attribute,
	// causing button row overflow on narrow screens. No HTML/CSS/JS workaround exists.
	// Tested 2026-04-16: required, value, min/max, step - none hide the Clear button.
	function handleMobileTimeTrigger(e: Event) {
		e.stopPropagation();
		mobileSuggestedTime = suggestedTaskTime(calendarValue);
		mobileTimePickerOpen = true;
	}
	
	// Mobile: Custom time picker confirm callback
	function handleMobileTimeConfirm(h: number, m: number) {
		timeValue = new Time(h, m);
		hasTime = true;
		showTimeCheckbox = true;
		updateValue();
	}

	// Mobile: drop the time and keep the date (desktop: unticking "Set time")
	function handleMobileTimeRemove() {
		timeValue = new Time(0, 0);
		hasTime = false;
		showTimeCheckbox = false;
		updateValue();
	}
</script>

<div 
	bind:this={containerRef}
	class="date-time-picker-container"
	data-date-time-picker="true"
	onblur={handleContainerBlur}
	onfocus={handleContainerFocus}
>
	<!-- Mobile: date drawer + time drawer -->
	{#if isMobile.matches}
		<button
			type="button"
			onclick={handleTriggerClick}
			class={cn(
				"flex items-center text-sm ring-offset-background",
				"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
				"disabled:cursor-not-allowed disabled:opacity-50",
				variant === 'default' && [
					"h-10 w-full justify-between rounded-md border border-input bg-background px-3 py-2",
					"hover:bg-accent hover:text-accent-foreground",
					"placeholder:text-muted-foreground"
				],
				variant === 'ghost' && [
					"gap-2 hover:bg-muted rounded px-2 py-1 transition-colors"
				],
				!calendarValue && "text-muted-foreground",
				className
			)}
			{disabled}
			aria-label={$t('task.fields.select_date')}
		>
			<span class="flex items-center gap-2">
				<CalendarIcon class="h-4 w-4" />
				{getDisplayText()}
			</span>
			<span class="ms-auto flex items-center gap-1">
				{#if value && !disabled}
					<span
						onclick={handleMobileTimeTrigger}
						class="flex items-center justify-center min-w-[44px] min-h-[44px] -my-2 rounded-sm opacity-70 hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer"
						aria-label={$t('task.fields.add_time')}
						role="button"
						tabindex="0"
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								handleMobileTimeTrigger(e);
							}
						}}
					>
						<Clock class="h-5 w-5" />
					</span>
				{/if}
				{#if value && !disabled && variant === 'default'}
					<span
						onclick={(e) => {
							e.stopPropagation();
							clearSelection();
						}}
						class="flex items-center justify-center min-w-[44px] min-h-[44px] -my-2 rounded-sm opacity-70 hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer"
						aria-label={$t('task.fields.clear_date')}
						role="button"
						tabindex="0"
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								e.stopPropagation();
								clearSelection();
							}
						}}
					>
						<X class="h-5 w-5" />
					</span>
				{/if}
			</span>
		</button>
		
		<!-- Mobile: date drawer, the same on Android, iOS and the web (guideline 53) -->
		<MobileDatePicker
			bind:open={mobileDatePickerOpen}
			value={calendarValue}
			minValue={minDateValue}
			maxValue={maxDateValue}
			{locale}
			weekStartsOn={$weekStartsOn}
			title={$t('task.fields.select_date')}
			cancelLabel={$t('common.cancel')}
			onSelect={handleMobileDateSelect}
		/>
		<!-- Mobile: Custom time picker drawer (replaces native <input type="time"> due to Chromium Clear button overflow bug) -->
		<MobileTimePicker
			bind:open={mobileTimePickerOpen}
			hour={hasTime ? timeValue.hour : mobileSuggestedTime.hour}
			minute={hasTime ? timeValue.minute : mobileSuggestedTime.minute}
			title={$t('task.fields.set_time') || 'Set time'}
			cancelLabel={$t('common.cancel') || 'Cancel'}
			confirmLabel={$t('common.save') || 'Save'}
			removeLabel={$t('task.remove_time')}
			onConfirm={handleMobileTimeConfirm}
			onRemove={hasTime ? handleMobileTimeRemove : undefined}
		/>
	
	<!-- Desktop: Popover with deferred save -->
	{:else}
		<Popover open={popoverOpen} onOpenChange={handlePopoverOpenChange}>
			<PopoverTrigger
				class={cn(
					"flex items-center text-sm ring-offset-background",
					"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
					"disabled:cursor-not-allowed disabled:opacity-50",
					variant === 'default' && [
						"h-10 w-full justify-between rounded-md border border-input bg-background px-3 py-2",
						"hover:bg-accent hover:text-accent-foreground",
						"placeholder:text-muted-foreground"
					],
					variant === 'ghost' && [
						"gap-2 hover:bg-muted rounded px-2 py-1 transition-colors"
					],
					!calendarValue && "text-muted-foreground",
					className
				)}
				{disabled}
				aria-label={$t('task.fields.select_date')}
			>
				<span class="flex items-center gap-2">
					<CalendarIcon class="h-4 w-4" />
					{getDisplayText()}
				</span>
				{#if value && !disabled && variant === 'default'}
					<span
						onclick={(e) => {
							e.stopPropagation();
							clearSelection();
						}}
						class="ms-auto rounded-sm opacity-70 hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer p-0.5"
						aria-label={$t('task.fields.clear_date')}
						role="button"
						tabindex="0"
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								e.stopPropagation();
								clearSelection();
							}
						}}
					>
						<X class="h-4 w-4" />
					</span>
				{/if}
			</PopoverTrigger>
			
			<PopoverContent 
				class="w-auto p-0" 
				align="start"
				trapFocus={false}
			>
				<div class="p-3">
					<Calendar 
						type="single" 
						bind:value={tempCalendarValue}
						onValueChange={handleCalendarChange}
						minValue={minDateValue}
						maxValue={maxDateValue}
						{locale}
						weekStartsOn={$weekStartsOn}
					/>
					
					{#if tempCalendarValue}
						<div class="border-t mt-3 pt-3 space-y-3">
							<!-- Time checkbox -->
							<div class="flex items-center gap-2">
								<Checkbox
									id="time-checkbox"
									checked={tempShowTimeCheckbox}
									onCheckedChange={handleTimeCheckboxChange}
								/>
								<Label 
									for="time-checkbox" 
									class="text-sm font-medium cursor-pointer flex items-center gap-2"
								>
									<Clock class="h-4 w-4" />
									{$t('task.fields.add_time')}
								</Label>
							</div>
							
							<!-- Time input -->
							{#if tempShowTimeCheckbox}
								<div class="space-y-2">
									<TimeFieldInput
										value={tempTimeValue}
										onValueChange={handleTimeChange}
										{hourCycle}
										{locale}
									/>
								</div>
							{/if}
						</div>
					{/if}
				</div>
				
				<!-- Confirm / Cancel buttons -->
				<div class="border-t px-3 py-2 flex gap-2 justify-end">
					<Button variant="outline" size="sm" onclick={handlePopoverCancel}>
						{$t('common.cancel') || 'Anuluj'}
					</Button>
					<Button size="sm" onclick={handlePopoverConfirm}>
						{$t('common.save') || 'Zapisz'}
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	{/if}
</div>

<style>
	.date-time-picker-container {
		position: relative;
	}
</style>
