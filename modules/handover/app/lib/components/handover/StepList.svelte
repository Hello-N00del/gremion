<script lang="ts">
  import { enhance } from '$app/forms'
  import { lang, t } from '$lib/i18n'
  import { formatMoment } from '$lib/handover/format'
  import { errorLabel } from '$lib/handover/meta'
  import type { Step } from '$lib/server/handover/backend/events-client'

  // The steps the modules of a track ask for before a handover can pass (for example: the open cards were looked
  // through). The outgoing person or an admin marks a step as done through the page's completeStep action; everybody
  // else reads. The text of a step is the load's (`labels`, by the step's key).
  let { steps, labels, canEdit, error = null }: { steps: readonly Step[]; labels: Record<string, string>; canEdit: boolean; error?: string | null } = $props()
</script>

{#if steps.length === 0}
  <p class="step-empty">{$t('handover.event.steps.none')}</p>
{:else}
  <ul class="step-list">
    {#each steps as step (step.key)}
      <li class="step-item">
        <span class="step-label">{labels[step.key] ?? step.key}</span>
        {#if step.required}<span class="step-badge">{$t('handover.event.steps.required')}</span>{/if}
        {#if step.completedAt}
          <span class="step-done">{$t('handover.event.steps.done', { when: formatMoment(step.completedAt, $lang) })}</span>
        {:else if canEdit}
          <form method="POST" action="?/completeStep" use:enhance>
            <input type="hidden" name="stepKey" value={step.key} />
            <button type="submit" class="btn btn-sm step-btn">{$t('handover.event.steps.complete')}</button>
          </form>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
{#if error}
  <p class="step-error" role="alert">{errorLabel(error)}</p>
{/if}

<style>
  .step-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .step-item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    min-width: 0;
  }
  .step-label {
    font-size: 14px;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .step-badge {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-muted);
  }
  .step-done {
    font-size: 13px;
    color: var(--ink-2);
  }
  .step-btn {
    min-height: var(--touch-target-min);
  }
  .step-empty {
    margin: 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .step-error {
    margin: 8px 0 0;
    font-size: 13px;
    color: var(--danger, #b3261e);
  }
</style>
