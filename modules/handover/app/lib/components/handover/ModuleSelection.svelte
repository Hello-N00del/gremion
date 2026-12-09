<script lang="ts">
  import { untrack } from 'svelte'
  import { t } from '$lib/i18n'

  // Chooses which modules contribute their part to a handover of a track (board: open cards, minutes: open
  // action items and resolutions, calendar: upcoming events, files: the unit's folder). A module that is off on
  // this installation simply contributes nothing. `onchange` gets the module ids in the order of `modules`, then
  // any id the track already holds that this build does not offer, so a save never drops one silently.
  let {
    modules,
    selected,
    onchange,
    disabled = false,
  }: {
    modules: readonly string[]
    selected: readonly string[]
    onchange: (selection: string[]) => void
    disabled?: boolean
  } = $props()

  const uid = $props.id()
  let chosen = $state<string[]>(untrack(() => [...selected]))

  function toggle(id: string, on: boolean) {
    const next = new Set(chosen)
    if (on) next.add(id)
    else next.delete(id)
    chosen = [...modules.filter((m) => next.has(m)), ...[...next].filter((m) => !modules.includes(m))]
    onchange(chosen)
  }
</script>

<div class="modsel">
  <p class="modsel-help">{$t('handover.admin.modulesHelp')}</p>
  <fieldset class="modsel-set" {disabled}>
    <legend class="modsel-legend">{$t('handover.admin.modulesHeading')}</legend>
    {#each modules as id (id)}
      <label class="modsel-row" for="{uid}-m-{id}">
        <input id="{uid}-m-{id}" type="checkbox" {disabled} checked={chosen.includes(id)} onchange={(e) => toggle(id, e.currentTarget.checked)} />
        <span>{$t(`handover.track.module.${id}`)}</span>
      </label>
    {/each}
  </fieldset>
</div>

<style>
  .modsel-help {
    margin: 0 0 6px;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .modsel-set {
    margin: 0;
    padding: 4px 10px 6px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    min-width: 0;
  }
  .modsel-legend {
    padding: 0 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-muted);
  }
  .modsel-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--touch-target-min);
    font-size: 14px;
    cursor: pointer;
  }
  .modsel-row input {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    accent-color: var(--accent);
  }
</style>
