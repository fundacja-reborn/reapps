<script lang="ts">
  /**
   * The code field of a form that needs the second factor of an account with
   * 2FA on (turning 2FA off, deleting the account, replacing the recovery
   * codes). One field takes a code from the authenticator app or a recovery
   * code; the server tells them apart.
   *
   * The page owns the value and the error (`secondFactorFieldErrorKey` in
   * `@reborn/utils`); the hint stays under the field either way.
   */
  import { t } from 'svelte-i18n';
  import { Input } from '../input';
  import { Label } from '../label';

  let {
    id,
    value = $bindable(''),
    ref = $bindable(null),
    error = null,
    disabled = false,
    oninput
  }: {
    id: string;
    value?: string;
    ref?: HTMLElement | null;
    error?: string | null;
    disabled?: boolean;
    oninput?: () => void;
  } = $props();

  const describedBy = $derived(error ? `${id}-error ${id}-hint` : `${id}-hint`);
</script>

<div class="space-y-2">
  <Label for={id}>{$t('auth.second_factor.code_label')}</Label>
  <Input
    {id}
    type="text"
    autocomplete="one-time-code"
    autocapitalize="characters"
    autocorrect="off"
    spellcheck={false}
    maxlength={20}
    placeholder="000000"
    bind:value
    bind:ref
    {disabled}
    {oninput}
    aria-invalid={error ? 'true' : undefined}
    aria-describedby={describedBy}
    class="font-mono text-lg tracking-widest {error ? 'border-destructive' : ''}"
  />
  {#if error}
    <p id="{id}-error" class="text-sm text-destructive">{error}</p>
  {/if}
  <p id="{id}-hint" class="text-sm text-muted-foreground">
    {$t('auth.second_factor.code_hint')}
  </p>
</div>
