<script lang="ts">
  // The rights of a role or office bundle, grouped by module. It shows what the server offers (GET /api/rights/assignable) and
  // decides nothing about who may pick what. A right that is a fact of the roster is never part of a bundle and is not shown.
  import { rightDef } from '@gremion/rights'
  import type { AssignableRight } from '$lib/server/members-admin/assignable'
  import Pill from '$lib/components/pills/Pill.svelte'
  import Icon from '$lib/components/ui/Icon.svelte'
  import { lang, t } from '$lib/i18n'

  interface Props {
    rights: AssignableRight[]
    selected: string[]
    onchange: (next: string[]) => void
    disabled?: boolean
  }

  let { rights, selected, onchange, disabled = false }: Props = $props()

  const uid = $props.id()
  const MODULES = ['kernel', 'board', 'calendar', 'votes', 'elections', 'content', 'files', 'messaging', 'publishing', 'handover', 'vault', 'finance']

  const groups = $derived.by(() => {
    const byModule = new Map<string, AssignableRight[]>()
    for (const r of rights) {
      if (rightDef(r.key)?.statuteBound) continue
      const module = MODULES.includes(r.module) ? r.module : 'other'
      const list = byModule.get(module)
      if (list) list.push(r)
      else byModule.set(module, [r])
    }
    return [...byModule].map(([module, list]) => ({ module, list }))
  })

  function toggle(key: string) {
    onchange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key])
  }
</script>

{#each groups as g (g.module)}
  <fieldset class="mb-4 min-w-0">
    <legend class="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">{$t(`members.admin.roles.module.${g.module}`)}</legend>
    {#each g.list as r (r.key)}
      {@const id = `${uid}-${r.key}`}
      <label class="flex min-h-[var(--touch-target-min)] cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-base" for={id}>
        <input
          {id}
          type="checkbox"
          class="h-5 w-5 shrink-0"
          checked={selected.includes(r.key)}
          {disabled}
          aria-labelledby={`${id}-name`}
          aria-describedby={r.privileged || r.notYetActive ? `${id}-marks` : undefined}
          onchange={() => toggle(r.key)}
        />
        <span id={`${id}-name`} class="min-w-0 flex-1">{$lang === 'en' ? r.labelEn : r.labelDe}</span>
        {#if r.privileged || r.notYetActive}
          <span id={`${id}-marks`} class="flex flex-wrap items-center gap-2">
            {#if r.privileged}
              <Pill tone="warn" icon="shield">{$t('members.admin.roles.privileged')}</Pill>
            {/if}
            {#if r.notYetActive}
              <span class="inline-flex items-center gap-1 text-xs text-ink-muted">
                <Icon name="info" size={12} />{$t('members.admin.roles.notYetActive')}
              </span>
            {/if}
          </span>
        {/if}
      </label>
    {/each}
  </fieldset>
{/each}
