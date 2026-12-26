<script lang="ts">
	import { cn } from "../../utils/cn";

	let { class: className, children }: {
		class?: string;
		children: any;
	} = $props();
</script>

<div class={cn('divide-y divide-border', className)}>
	{@render children()}
</div>

