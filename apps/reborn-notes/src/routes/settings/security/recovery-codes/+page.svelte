<script lang="ts">
  /**
   * The recovery codes moved into the 2FA settings: they are part of a 2FA
   * setup and stand in for the authenticator app, nothing else. This address
   * still opens the right place (bookmarks, the browser history, links in
   * older texts), and replaces itself in the history so "back" does not
   * bounce here again.
   */
  import { onMount } from 'svelte';
  import { goto } from '$lib/utils/navigation';

  onMount(() => {
    void goto('/settings/security/two-factor', { replaceState: true });
  });
</script>
