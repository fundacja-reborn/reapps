<!--
  @component
  Reminder that this native build's server traffic is paused until the app is
  updated (`update-pause.ts` in @reborn/platform). Shown while the update check
  says 'required': under UpdateRequiredGate until "Continue without sync", then
  at the top of the app. Not dismissible - it is the one place that says why
  nothing syncs. Hidden in local mode (no account, nothing to sync) except on
  the sign-in and sign-up screens (`pausedBannerVisible`). Calm colours on
  purpose: the data is safe on the device, the user only has to update.
  Rendered native-gated from +layout.svelte.
-->
<script lang="ts">
  import { slide } from 'svelte/transition';
  import { prefersReducedMotion } from 'svelte/motion';
  import { CirclePause } from '@lucide/svelte';
  import { page } from '$app/stores';
  import { appUpdateStore, pausedBannerVisible } from '$lib/stores/app-update.store';
  import { localOnly } from '$lib/stores/sync-status.store';
  import { t } from '$lib/stores/i18n.store';

  function openStore(url: string) {
    // External origin - the shell opens it in the store app or the browser.
    window.open(url, '_blank', 'noopener');
  }
</script>

{#if pausedBannerVisible($appUpdateStore, $localOnly, $page.route.id)}
  <!-- Same frame as SessionExpiredBanner: sticky, opaque, and padded under the
    iOS notch / Dynamic Island (env() is 0 elsewhere). -->
  <div
    transition:slide={{ duration: prefersReducedMotion.current ? 0 : 200 }}
    class="sticky top-0 z-50 bg-background"
  >
    <div
      role="status"
      class="flex w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-muted px-4 pb-2.5 pt-[max(0.625rem,env(safe-area-inset-top,0px))] text-sm text-foreground"
    >
      <span class="flex items-center gap-2">
        <CirclePause class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span>{$t('app.update_gate.paused_banner')}</span>
      </span>
      {#if $appUpdateStore.storeUrl}
        {@const storeUrl = $appUpdateStore.storeUrl}
        <button
          type="button"
          onclick={() => openStore(storeUrl)}
          class="font-medium underline underline-offset-4 hover:no-underline"
        >
          {$t('app.update_gate.open_store')}
        </button>
      {/if}
    </div>
  </div>
{/if}
