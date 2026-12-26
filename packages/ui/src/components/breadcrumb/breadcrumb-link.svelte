<script lang="ts">
	import { cn } from '../../utils/cn';
	import type { HTMLAnchorAttributes } from 'svelte/elements';

	let {
		class: className = '',
		children,
		...restProps
	}: HTMLAnchorAttributes & {
		children?: any;
	} = $props();
</script>

<a
	class={cn('transition-colors hover:text-foreground', className)}
	{...restProps}
>
	{@render children?.()}
</a>
