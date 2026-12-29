<script lang="ts">
  /**
   * The recovery codes of an account with 2FA on, inside the 2FA settings of
   * both apps: how many are left, when the set was made and last used, and a
   * new set on request.
   *
   * The codes are part of 2FA and nothing else: a code stands in for the one
   * from the authenticator app. So this card lives on the 2FA page and is
   * shown only while 2FA is on; an account without 2FA has no use for codes.
   *
   * A new set replaces the one that guards the account, so it takes a second
   * factor (the authenticator or one of the current codes). The field is
   * always shown; the server decides whether the code was needed.
   *
   * Errors sit where the user acted: the code's under its field, a failed
   * request right above the buttons.
   */
  import { tick } from 'svelte';
  import { t, textDirection } from '@reborn/i18n';
  import { AlertTriangle, RefreshCw, ShieldAlert, ShieldCheck } from '@lucide/svelte';
  import { Alert, AlertDescription } from '../alert';
  import { Button } from '../button';
  import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../card';
  import RecoveryCodesList from './RecoveryCodesList.svelte';
  import SecondFactorField from './SecondFactorField.svelte';
  import type {
    RecoveryCodesAnswerView,
    RecoveryCodesFieldState,
    RecoveryCodesLevelView,
    RecoveryCodesView
  } from './recovery-codes-types';

  let {
    status,
    level,
    formatDate,
    generate,
    codeErrorFor,
    onSave,
    copy,
    onGenerated
  }: {
    status: RecoveryCodesView;
    /** `recoveryCodesLevel(status)` of `@reborn/utils`. */
    level: RecoveryCodesLevelView;
    /** A stored time as the app's settings show dates. */
    formatDate: (iso: string) => string;
    /** Ask the server for a new set, with the second factor the user typed. */
    generate: (code: string) => Promise<RecoveryCodesAnswerView>;
    /** The error under the code field, or null (`secondFactorFieldErrorKey`, translated). */
    codeErrorFor: (code: string, state: RecoveryCodesFieldState) => string | null;
    /** Save the codes as a file. */
    onSave: (codes: string[]) => void;
    /** Copy text to the clipboard; resolves false when nothing was copied. */
    copy: (text: string) => Promise<boolean>;
    /** A new set was made: the page updates the status it shows. */
    onGenerated: (codes: string[]) => void;
  } = $props();

  let confirming = $state(false);
  let isGenerating = $state(false);
  let code = $state('');
  let codeAttempted = $state(false);
  let codeRejected = $state(false);
  let codeInput = $state<HTMLElement | null>(null);
  let actionError = $state<string | null>(null);
  let newCodes = $state<string[]>([]);

  const codeError = $derived(
    codeErrorFor(code, { attempted: codeAttempted, rejected: codeRejected })
  );

  // With unused codes on hand the action replaces them; without any it is the
  // account's way back to having some.
  const actionLabel = $derived(
    level === 'none' ? $t('auth.recovery_codes.generate') : $t('auth.recovery_codes.regenerate')
  );

  function resetForm() {
    confirming = false;
    code = '';
    codeAttempted = false;
    codeRejected = false;
    actionError = null;
  }

  async function openForm() {
    confirming = true;
    await tick();
    codeInput?.focus();
  }

  async function submit() {
    actionError = null;
    codeRejected = false;
    codeAttempted = true;
    // A text that cannot be a code is not sent: it would only use up an attempt.
    if (codeErrorFor(code, { attempted: true, rejected: false })) {
      codeInput?.focus();
      return;
    }

    let focusCode = false;
    isGenerating = true;
    try {
      const answer = await generate(code.trim());
      if (answer.ok) {
        newCodes = answer.codes;
        resetForm();
        onGenerated(answer.codes);
      } else if (answer.reason === 'code_invalid' || answer.reason === 'code_required') {
        codeRejected = true;
        focusCode = true;
      } else if (answer.reason === 'locked') {
        actionError = $t('auth.recovery_codes.too_many_attempts');
      } else {
        actionError = $t('auth.recovery_codes.generate_error');
      }
    } catch {
      actionError = $t('auth.recovery_codes.generate_error');
    } finally {
      isGenerating = false;
    }
    // The field is disabled while the request runs; focus it once it is back.
    if (focusCode) {
      await tick();
      codeInput?.focus();
    }
  }
</script>

<Card>
  <CardHeader>
    <CardTitle class="text-base flex items-center gap-2">
      {#if level === 'ok'}
        <ShieldCheck class="h-4 w-4 text-muted-foreground" />
      {:else}
        <ShieldAlert class="h-4 w-4 text-muted-foreground" />
      {/if}
      {$t('auth.recovery_codes.title')}
    </CardTitle>
    <CardDescription>
      {$t('auth.recovery_codes.description')}
    </CardDescription>
  </CardHeader>
  <CardContent class="space-y-4">
    {#if level === 'ok'}
      <p class="text-sm font-medium" data-recovery-codes-status="ok">
        {$t('auth.recovery_codes.status_available', {
          values: { available: status.available, total: status.total }
        })}
      </p>
    {:else}
      <Alert data-recovery-codes-status={level}>
        <AlertTriangle class="h-4 w-4" />
        <AlertDescription>
          {level === 'none'
            ? $t('auth.recovery_codes.status_none')
            : $t('auth.recovery_codes.status_low', { values: { count: status.available } })}
        </AlertDescription>
      </Alert>
    {/if}

    <div class="space-y-1 text-sm text-muted-foreground">
      {#if status.generatedAt}
        <p>
          {$t('auth.recovery_codes.generated_label')}
          <bdi dir={$textDirection}>{formatDate(status.generatedAt)}</bdi>
        </p>
      {/if}
      {#if status.lastUsedAt}
        <p>
          {$t('auth.recovery_codes.last_used_label')}
          <bdi dir={$textDirection}>{formatDate(status.lastUsedAt)}</bdi>
        </p>
      {/if}
      <p>{$t('auth.recovery_codes.account_wide')}</p>
    </div>

    {#if !confirming}
      <Button
        type="button"
        variant={level === 'none' ? 'default' : 'outline'}
        onclick={openForm}
        class="w-full sm:w-auto"
      >
        <RefreshCw class="h-4 w-4 me-2" />
        {actionLabel}
      </Button>
    {:else}
      <form
        onsubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        class="space-y-4"
      >
        {#if status.available > 0}
          <Alert>
            <AlertTriangle class="h-4 w-4" />
            <AlertDescription>
              {$t('auth.recovery_codes.regenerate_warning')}
            </AlertDescription>
          </Alert>
        {/if}

        <SecondFactorField
          id="recovery-codes-confirm"
          bind:value={code}
          bind:ref={codeInput}
          error={codeError}
          disabled={isGenerating}
          oninput={() => (codeRejected = false)}
        />

        {#if actionError}
          <Alert variant="destructive">
            <AlertDescription>{actionError}</AlertDescription>
          </Alert>
        {/if}

        <div class="flex gap-2 flex-wrap">
          <Button type="submit" disabled={isGenerating}>
            {isGenerating ? $t('auth.recovery_codes.generating') : actionLabel}
          </Button>
          <Button type="button" variant="outline" onclick={resetForm} disabled={isGenerating}>
            {$t('common.cancel')}
          </Button>
        </div>
      </form>
    {/if}

    {#if newCodes.length > 0}
      <div class="rounded-lg border border-primary/50 p-4 space-y-4" data-recovery-codes-new>
        <div class="space-y-1">
          <p class="text-base font-semibold text-primary">
            {$t('auth.recovery_codes.new_title')}
          </p>
          <p class="text-sm text-muted-foreground">
            {$t('auth.recovery_codes.new_description')}
          </p>
        </div>
        <RecoveryCodesList codes={newCodes} {onSave} {copy} />
      </div>
    {/if}
  </CardContent>
</Card>
