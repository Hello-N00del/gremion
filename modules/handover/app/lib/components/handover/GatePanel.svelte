<script lang="ts">
  import { enhance } from '$app/forms'
  import { t } from '$lib/i18n'
  import { FLOOR_INCOMING, GAP_CODES, NO_SUCCESSOR, gapTargetOf } from '$lib/handover/gate-view'
  import { errorLabel } from '$lib/handover/meta'
  import type { EventView } from '$lib/server/handover/backend/events-client'

  // What still holds a handover back: every required item that is open (with a way to record a gap for it, for a person
  // who may edit), every item a gap covers, and what the signature still needs. A gap is the escape hatch of the
  // completeness gate: a required section cannot be silently empty, but it can be left empty ON THE RECORD, with a reason.
  // An answer of a module that no section asks for cannot carry a gap: it clears when the module is asked again.
  let {
    gate,
    floor,
    labels,
    canEdit,
    hasIncoming,
    error = null,
  }: {
    gate: EventView['gate']
    floor: EventView['floor']
    labels: Record<string, string>
    canEdit: boolean
    /** A successor is named among the signatories. */
    hasIncoming: boolean
    error?: string | null
  } = $props()

  let gapFor = $state<string | null>(null)
  const listed = $derived(gate.items.filter((i) => i.required && (i.state === 'open' || i.state === 'gap')))
  const needsNoSuccessor = $derived(floor.missing.includes(FLOOR_INCOMING) && !hasIncoming)
</script>

<section class="gate" aria-labelledby="gate-title">
  <h2 id="gate-title" class="gate-title">{$t('handover.gate.title')}</h2>

  {#if gate.ok}
    <p class="gate-ok">{$t('handover.gate.ok')}</p>
  {/if}

  {#if listed.length > 0}
    <ul class="gate-list">
      {#each listed as item (item.id)}
        {@const target = gapTargetOf(item.id)}
        <li class="gate-item">
          <div class="gate-line">
            <span class="gate-label">{labels[item.id] ?? item.id}</span>
            <span class="gate-kind">{$t(`handover.gate.kind.${item.kind}`)}</span>
            <span class="gate-state" class:gate-state-gap={item.state === 'gap'}>{$t(`handover.gate.state.${item.state}`)}</span>
            {#if item.state === 'open' && canEdit}
              {#if target}
                <button type="button" class="btn btn-sm gate-btn" aria-expanded={gapFor === item.id} onclick={() => (gapFor = gapFor === item.id ? null : item.id)}>
                  {$t('handover.gate.recordGap')}
                </button>
              {:else}
                <span class="gate-hint">{$t('handover.event.gate.noGap')}</span>
              {/if}
            {/if}
          </div>
          {#if gapFor === item.id && target}
            <form class="gate-form" method="POST" action="?/addGap" use:enhance>
              {#if 'sectionId' in target}
                <input type="hidden" name="sectionId" value={target.sectionId} />
              {:else}
                <input type="hidden" name="stepKey" value={target.stepKey} />
              {/if}
              <label class="gate-field-label" for="gap-code-{item.id}">{$t('handover.event.gap.reason')}</label>
              <select id="gap-code-{item.id}" class="gate-field" name="code">
                {#each GAP_CODES as code (code)}<option value={code}>{$t(`handover.gap.code.${code}`)}</option>{/each}
              </select>
              <label class="gate-field-label" for="gap-note-{item.id}">{$t('handover.event.gap.note')}</label>
              <textarea id="gap-note-{item.id}" class="gate-field" name="note" rows="3" maxlength="2000"></textarea>
              <div class="gate-actions">
                <button type="submit" class="btn btn-primary btn-sm gate-btn">{$t('handover.event.gap.save')}</button>
                <button type="button" class="btn btn-sm gate-btn" onclick={() => (gapFor = null)}>{$t('handover.event.gap.cancel')}</button>
              </div>
            </form>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if !floor.ok}
    <h3 class="gate-sub">{$t('handover.event.gate.floorMissing')}</h3>
    <ul class="gate-list">
      {#each floor.missing as code (code)}
        <li class="gate-item">{$t(`handover.gate.floor.${code}`)}</li>
      {/each}
    </ul>
    {#if needsNoSuccessor && canEdit}
      <form class="gate-form" method="POST" action="?/addGap" use:enhance>
        <input type="hidden" name="code" value={NO_SUCCESSOR} />
        <button type="submit" class="btn btn-sm gate-btn">{$t('handover.event.designate.noSuccessorNote')}</button>
      </form>
    {/if}
  {/if}

  {#if error}
    <p class="gate-error" role="alert">{errorLabel(error)}</p>
  {/if}
</section>

<style>
  .gate {
    min-width: 0;
  }
  .gate-title {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 600;
  }
  .gate-sub {
    margin: 12px 0 4px;
    font-size: 14px;
    font-weight: 600;
  }
  .gate-ok {
    margin: 0;
    font-size: 14px;
    color: var(--ink-2);
  }
  .gate-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .gate-item {
    font-size: 14px;
    min-width: 0;
  }
  .gate-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }
  .gate-label {
    font-weight: 500;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .gate-kind,
  .gate-hint {
    font-size: 12px;
    color: var(--ink-muted);
  }
  .gate-state {
    font-size: 12px;
    color: var(--ink-2);
  }
  .gate-state-gap {
    color: var(--ink-muted);
  }
  .gate-btn {
    min-height: var(--touch-target-min);
  }
  .gate-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
  }
  .gate-field-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .gate-field {
    box-sizing: border-box;
    width: 100%;
    padding: 8px 10px;
    font-size: 16px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: inherit;
  }
  .gate-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .gate-error {
    margin: 8px 0 0;
    font-size: 13px;
    color: var(--danger, #b3261e);
  }
</style>
