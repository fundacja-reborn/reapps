<!-- AuthLayout.svelte -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Card, CardContent } from '../card';
  import AuthLocaleSwitcher from './AuthLocaleSwitcher.svelte';
  import AuthThemeSwitcher from './AuthThemeSwitcher.svelte';

  let {
    title = '',
    subtitle = '',
    header,
    children,
    footer,
    showLocaleSwitcher = true,
    showThemeSwitcher = true,
    themeStorageKey = 'reborn-theme'
  }: {
    title?: string;
    subtitle?: string;
    header?: Snippet;
    children: Snippet;
    footer?: Snippet;
    showLocaleSwitcher?: boolean;
    showThemeSwitcher?: boolean;
    themeStorageKey?: string;
  } = $props();

  // Smallest gap above the content. With the switchers shown it is their top
  // edge plus their height and a gap, so the content stays clear of them: in a
  // viewport shorter than the content (soft keyboard open, a long form) the
  // content starts at the top edge, where the logo ran into the switchers
  // under the former py-8.
  const topGap = $derived(
    showLocaleSwitcher || showThemeSwitcher
      ? 'min-h-[calc(max(1rem,env(safe-area-inset-top,0px))+2.5rem)]'
      : 'min-h-8'
  );
</script>

<!-- height/min-height subtract --rn-keyboard-inset (set on :root by the app
     layout's visual-viewport tracker; 0/unset elsewhere) so the soft keyboard
     does not overlap the focused field on iOS native: the scroll viewport
     shrinks to the area above the keyboard, re-centering a short card there and
     letting a tall form scroll its focused input into view. -->
<div class="relative h-[calc(100dvh-var(--rn-keyboard-inset,0px))] overflow-y-auto">
  <!-- A column with a growing spacer above and below the content. The two
       share the free height equally, so the content sits in the middle of the
       viewport; when half of the free height is less than a spacer's minimum,
       that spacer keeps its minimum and the other takes what is left. Padding
       of the same size on both sides did the first part too, but made the page
       scroll as soon as the content came within twice the top gap of the
       viewport height (the sign-up form on a phone, with no keyboard open). -->
  <div
    class="min-h-[calc(100dvh-var(--rn-keyboard-inset,0px))] flex flex-col items-center px-4 sm:px-6 lg:px-8 relative"
  >
    {#if showLocaleSwitcher || showThemeSwitcher}
      <!-- top: max() keeps the switchers below the iOS notch/Dynamic Island (env() is 0 elsewhere) -->
      <div
        class="absolute top-[max(1rem,env(safe-area-inset-top,0px))] inset-e-4 flex items-center gap-2"
      >
        {#if showThemeSwitcher}
          <AuthThemeSwitcher {themeStorageKey} />
        {/if}
        {#if showLocaleSwitcher}
          <AuthLocaleSwitcher />
        {/if}
      </div>
    {/if}

    <div class="flex-1 {topGap}" aria-hidden="true"></div>

    <div class="max-w-md w-full space-y-8">
      {#if header || title || subtitle}
        <div class="text-center">
          {#if header}
            <div class="flex justify-center mb-2">
              {@render header()}
            </div>
          {:else if title}
            <h2 class="text-3xl font-bold tracking-tight">
              {title}
            </h2>
          {/if}
          {#if subtitle}
            <p class="mt-2 text-sm text-muted-foreground">
              {subtitle}
            </p>
          {/if}
        </div>
      {/if}

      <Card>
        <CardContent class="p-6 sm:p-8">
          {@render children()}
        </CardContent>
      </Card>

      {#if footer}
        <div class="text-center">
          {@render footer()}
        </div>
      {/if}
    </div>

    <div class="flex-1 min-h-8" aria-hidden="true"></div>
  </div>
</div>
