<script lang="ts">
  import { untrack } from 'svelte'
  import { t } from '$lib/i18n'
  import type { BindingSelection, RoleOption, UnitOption } from '$lib/handover/track-card'

  // Chooses which offices (a role of a body) or whole bodies a track applies to. The picker works on kernel ids:
  // names are only what the person reads, and `onchange` gets ids and nothing else, so renaming an office in the
  // kernel later changes nothing that was stored. The list is the kernel's CURRENT offices: a binding to one that
  // no longer exists is not offered and is not sent again (a save would be refused as unknown_role forever).
  let {
    units,
    roles,
    selected,
    onchange,
    disabled = false,
  }: {
    units: readonly UnitOption[]
    roles: readonly RoleOption[]
    selected: readonly BindingSelection[]
    onchange: (selection: BindingSelection[]) => void
    disabled?: boolean
  } = $props()

  const uid = $props.id()
  const unitKey = (id: string): string => `u:${id}`
  const roleKey = (id: string): string => `r:${id}`

  const offered = $derived(new Set([...units.map((u) => unitKey(u.id)), ...roles.map((r) => roleKey(r.id))]))
  // the picker owns the choice from here on; it starts from the track's bindings that still exist
  let chosen = $state<Record<string, boolean>>(
    untrack(() => {
      const known = new Set([...units.map((u) => unitKey(u.id)), ...roles.map((r) => roleKey(r.id))])
      const out: Record<string, boolean> = {}
      for (const b of selected) {
        const key = b.kind === 'role' ? roleKey(b.roleId) : unitKey(b.orgUnitId)
        if (known.has(key)) out[key] = true
      }
      return out
    }),
  )

  const rolesOf = (unitId: string): RoleOption[] => roles.filter((r) => r.orgUnitId === unitId)

  function emit() {
    const out: BindingSelection[] = []
    for (const u of units) {
      if (chosen[unitKey(u.id)]) out.push({ kind: 'org_unit', orgUnitId: u.id })
      for (const r of rolesOf(u.id)) if (chosen[roleKey(r.id)]) out.push({ kind: 'role', roleId: r.id })
    }
    onchange(out)
  }

  function toggle(key: string, on: boolean) {
    if (!offered.has(key)) return
    chosen[key] = on
    emit()
  }
</script>

{#if units.length === 0}
  <p class="picker-none">{$t('handover.admin.bindingsNone')}</p>
{:else}
  <div class="picker">
    {#each units as u (u.id)}
      <fieldset class="picker-unit" {disabled}>
        <legend class="picker-legend">{u.name}</legend>
        <label class="picker-row" for="{uid}-u-{u.id}">
          <input id="{uid}-u-{u.id}" type="checkbox" {disabled} checked={chosen[unitKey(u.id)] ?? false} onchange={(e) => toggle(unitKey(u.id), e.currentTarget.checked)} />
          <span>{$t('handover.admin.bindingUnit', { name: u.name })}</span>
        </label>
        {#each rolesOf(u.id) as r (r.id)}
          <label class="picker-row picker-role" for="{uid}-r-{r.id}">
            <input id="{uid}-r-{r.id}" type="checkbox" {disabled} checked={chosen[roleKey(r.id)] ?? false} onchange={(e) => toggle(roleKey(r.id), e.currentTarget.checked)} />
            <span>{r.name}</span>
          </label>
        {/each}
      </fieldset>
    {/each}
  </div>
{/if}

<style>
  .picker {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .picker-unit {
    margin: 0;
    padding: 6px 10px 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    min-width: 0;
  }
  .picker-legend {
    padding: 0 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-muted);
    overflow-wrap: anywhere;
  }
  .picker-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--touch-target-min);
    font-size: 14px;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .picker-role {
    padding-left: 18px;
  }
  .picker-row input {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    accent-color: var(--accent);
  }
  .picker-none {
    margin: 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
</style>
