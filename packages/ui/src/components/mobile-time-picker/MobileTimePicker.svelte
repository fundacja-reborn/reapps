<script lang="ts">
	import { Drawer as DrawerPrimitive } from 'vaul-svelte';
	import { X } from '@lucide/svelte';
	import DrawerContent from '../drawer/drawer-content.svelte';
	import DrawerHeader from '../drawer/drawer-header.svelte';
	import DrawerTitle from '../drawer/drawer-title.svelte';
	import DrawerFooter from '../drawer/drawer-footer.svelte';
	import Root from '../button/button.svelte';
	import WheelColumn from './WheelColumn.svelte';

	let {
		open = $bindable(false),
		hour = 0,
		minute = 0,
		title = 'Set time',
		cancelLabel = 'Cancel',
		confirmLabel = 'Save',
		removeLabel = 'Remove time',
		onConfirm,
		onCancel,
		onRemove
	} = $props<{
		open?: boolean;
		hour?: number;
		minute?: number;
		title?: string;
		cancelLabel?: string;
		confirmLabel?: string;
		removeLabel?: string;
		onConfirm?: (hour: number, minute: number) => void;
		onCancel?: () => void;
		/** Given when a time is set: shows a button that takes the time away. */
		onRemove?: () => void;
	}>();

	const hours = Array.from({ length: 24 }, (_, i) => i);
	const minutes = Array.from({ length: 60 }, (_, i) => i);

	let tempHour = $state(0);
	let tempMinute = $state(0);
	// Taken when the drawer opens, so the button does not vanish while it slides away.
	let showRemove = $state(false);

	// Sync temp values when drawer opens
	$effect(() => {
		if (open) {
			tempHour = hour;
			tempMinute = minute;
			showRemove = !!onRemove;
		}
	});

	function handleConfirm() {
		onConfirm?.(tempHour, tempMinute);
		open = false;
	}

	function handleCancel() {
		onCancel?.();
		open = false;
	}

	function handleRemove() {
		onRemove?.();
		open = false;
	}

	function handleOpenChange(newOpen: boolean) {
		if (!newOpen && open) {
			// Closing without confirm = cancel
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

		<div class="flex items-center justify-center gap-0 px-6 py-2">
			<WheelColumn
				items={hours}
				bind:value={tempHour}
				label="H"
			/>

			<span class="text-3xl font-bold text-foreground px-3 mt-5 select-none">:</span>

			<WheelColumn
				items={minutes}
				bind:value={tempMinute}
				label="M"
			/>
		</div>

		<DrawerFooter class="gap-3 px-6 pb-8">
			{#if showRemove}
				<Root variant="ghost" class="w-full" onclick={handleRemove}>
					<X />
					{removeLabel}
				</Root>
			{/if}
			<div class="flex gap-3">
				<Root variant="outline" class="flex-1" onclick={handleCancel}>
					{cancelLabel}
				</Root>
				<Root class="flex-1" onclick={handleConfirm}>
					{confirmLabel}
				</Root>
			</div>
		</DrawerFooter>
	</DrawerContent>
</DrawerPrimitive.Root>
