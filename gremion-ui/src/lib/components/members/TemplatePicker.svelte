<script lang="ts">
  // Start a new bundle empty or from one of the vertical's templates. A template picks those rights of its bundle that are
  // offered here; it grants nothing by itself.
  import { BUNDLES } from '@gremion/rights'
  import type { AssignableRight } from '$lib/server/members-admin/assignable'
  import { t } from '$lib/i18n'

  interface Props {
    rights: AssignableRight[]
    onpick: (keys: string[]) => void
    disabled?: boolean
  }

  let { rights, onpick, disabled = false }: Props = $props()

  const uid = $props.id()
  const TEMPLATES = ['empty', 'chair', 'protocol_taker', 'marketing'] as const

  function pick(template: (typeof TEMPLATES)[number]) {
    const offered = new Set<string>(rights.map((r) => r.key))
    onpick(template === 'empty' ? [] : BUNDLES[template].filter((k) => offered.has(k)))
  }
</script>

<fieldset class="mb-4 min-w-0" aria-describedby={`${uid}-note`}>
  <legend class="mb-1 text-sm font-medium">{$t('members.admin.roles.template')}</legend>
  <div class="flex flex-wrap gap-x-4">
    {#each TEMPLATES as template (template)}
      {@const id = `${uid}-${template}`}
      <label class="flex min-h-[var(--touch-target-min)] cursor-pointer items-center gap-2 text-base" for={id}>
        <input {id} type="radio" class="h-5 w-5" name={`${uid}-template`} {disabled} onchange={() => pick(template)} />
        <span>{$t(`members.admin.roles.templates.${template}`)}</span>
      </label>
    {/each}
  </div>
  <p id={`${uid}-note`} class="text-xs text-ink-muted">{$t('members.admin.roles.templateNote')}</p>
</fieldset>
