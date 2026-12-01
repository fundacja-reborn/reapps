<script lang="ts">
  /**
   * Unread marker for the "What's new" entry points (avatar, avatar-menu item,
   * Settings row): a small dot shown while release notes newer than the last
   * opened dialog are waiting. Colour alone carries no meaning for a screen
   * reader, so pass `label` where the dot stands next to visible text (it is
   * read as "What's new, Unread updates"); leave it out where the parent's own
   * accessible name already says so (the avatar button's aria-label).
   *
   * Placement is the caller's (e.g. `ms-auto` in a menu row, `absolute
   * -top-0.5 -inset-e-0.5` on the avatar) - always logical sides, for RTL.
   */
  import { cn } from '../../utils/cn.js';

  let { label, class: className }: { label?: string; class?: string } = $props();
</script>

<span
  data-slot="whats-new-unread-dot"
  aria-hidden={label ? undefined : 'true'}
  class={cn('inline-block size-2 shrink-0 rounded-full bg-primary', className)}
>
  {#if label}<span class="sr-only">{label}</span>{/if}
</span>
