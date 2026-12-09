<script lang="ts">
  import { enhance } from '$app/forms'
  import { t } from '$lib/i18n'
  import { errorLabel } from '$lib/handover/meta'

  // The signature of the signed-in person for their own row of the signatories. It asks in what capacity they sign (the
  // capacity is part of the sealed record) and posts to the page's sign action. The page's action needs a FRESH step-up:
  // without one the person is sent to the step-up and comes back to this same page, so nothing is signed before then. While
  // the request runs the button is disabled: a double click signs once.
  let { signatoryId, error = null }: { signatoryId: string; error?: string | null } = $props()

  const uid = $props.id()
  let busy = $state(false)
</script>

<form
  class="sign-form"
  method="POST"
  action="?/sign"
  use:enhance={() => {
    busy = true
    return async ({ update }) => {
      await update()
      busy = false
    }
  }}
>
  <input type="hidden" name="signatoryId" value={signatoryId} />
  <label class="sign-label" for="{uid}-capacity">{$t('handover.event.signatories.capacity')}</label>
  <input id="{uid}-capacity" class="sign-input" name="capacity" type="text" maxlength="120" required autocomplete="off" disabled={busy} />
  <p class="sign-hint">{$t('handover.event.signatories.stepUp')}</p>
  {#if error}
    <p class="sign-error" role="alert">{errorLabel(error)}</p>
  {/if}
  <button type="submit" class="btn btn-primary sign-btn" disabled={busy}>{$t('handover.event.signatories.sign')}</button>
</form>

<style>
  .sign-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
  }
  .sign-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .sign-input {
    box-sizing: border-box;
    width: 100%;
    min-height: var(--touch-target-min);
    padding: 8px 10px;
    font-size: 16px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: inherit;
  }
  .sign-hint {
    margin: 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .sign-error {
    margin: 0;
    font-size: 13px;
    color: var(--danger, #b3261e);
  }
  .sign-btn {
    min-height: var(--touch-target-min);
    align-self: flex-start;
  }
</style>
