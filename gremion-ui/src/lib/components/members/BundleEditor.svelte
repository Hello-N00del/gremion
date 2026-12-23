<script lang="ts">
  // The bundle of a role or of an office: template (for a new one) and rights. A save replaces the whole bundle, so a right the
  // bundle already holds but that is not offered here (a module that is off, a right only the whole organisation's admin may
  // pick) is listed and stays ticked until the person unticks it.
  import { rightDef } from '@gremion/rights'
  import type { AssignableRight } from '$lib/server/members-admin/assignable'
  import RightPicker from './RightPicker.svelte'
  import TemplatePicker from './TemplatePicker.svelte'
  import { lang, t } from '$lib/i18n'

  interface Props {
    rights: AssignableRight[]
    selected: string[]
    onchange: (next: string[]) => void
    /** the bundle as it is stored; empty for a new one */
    current?: string[]
    templates?: boolean
    disabled?: boolean
  }

  let { rights, selected, onchange, current = [], templates = false, disabled = false }: Props = $props()

  const uid = $props.id()
  const kept = $derived(current.filter((k) => !rights.some((r) => r.key === k)))

  function labelOf(key: string): string {
    const def = rightDef(key)
    if (!def) return $t('members.admin.roles.unknownRight')
    return $lang === 'en' ? def.labelEn : def.labelDe
  }

  function toggle(key: string) {
    onchange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key])
  }
</script>

{#if templates}
  <TemplatePicker {rights} {disabled} onpick={onchange} />
{/if}

<RightPicker {rights} {selected} {disabled} {onchange} />

{#if kept.length > 0}
  <fieldset class="mb-4 min-w-0" aria-describedby={`${uid}-note`}>
    <legend class="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">{$t('members.admin.roles.otherRights')}</legend>
    <p id={`${uid}-note`} class="mb-1 text-xs text-ink-muted">{$t('members.admin.roles.otherRightsNote')}</p>
    {#each kept as key (key)}
      {@const id = `${uid}-${key}`}
      <label class="flex min-h-[var(--touch-target-min)] cursor-pointer items-center gap-3 text-base" for={id}>
        <input {id} type="checkbox" class="h-5 w-5 shrink-0" checked={selected.includes(key)} {disabled} aria-labelledby={`${id}-name`} onchange={() => toggle(key)} />
        <span id={`${id}-name`}>{labelOf(key)}</span>
      </label>
    {/each}
  </fieldset>
{/if}
