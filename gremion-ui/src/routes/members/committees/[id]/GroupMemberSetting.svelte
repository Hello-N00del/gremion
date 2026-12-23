<script lang="ts" module>
  export interface GroupRoleOption {
    key: string
    labelDe: string
    labelEn: string
    rights: { labelDe: string; labelEn: string }[]
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { lang, t } from '$lib/i18n'
  import { Button } from '$lib/components/ui/button'
  import { BUTTON, FIELD, attempt } from '$lib/components/members/member-answers'

  let {
    unitId,
    current,
    ownRoles,
    initial,
    cameBack = false,
    onSaved,
    onStepUp,
  }: {
    unitId: string
    /** the stored setting; null = the default */
    current: string | null
    /** the group's own roles that may be chosen */
    ownRoles: GroupRoleOption[]
    initial?: string
    cameBack?: boolean
    onSaved: (notices: string[]) => void | Promise<void>
    onStepUp: (choice: string) => void
  } = $props()

  const BUILT_IN = ['', 'helper', 'initiative_member']
  // '' is the default: all member functions, stored as null (or as `member`)
  const stored = $derived(current === null || current === 'member' ? '' : current)
  // follows the stored value until the person chooses, and again once the page has loaded anew
  let choice = $derived(stored)
  let back = $state(untrack(() => cameBack))
  let error = $state('')
  let busy = $state(false)
  untrack(() => {
    if (initial !== undefined) choice = initial
  })

  const label = (role: GroupRoleOption) => ($lang === 'en' ? role.labelEn : role.labelDe)
  const chosenRole = $derived(ownRoles.find((r) => r.key === choice))
  // a stored value that is not among the choices is still shown, so the page never claims the default for it
  const unlisted = $derived(!BUILT_IN.includes(stored) && !ownRoles.some((r) => r.key === stored))
  const known = $derived(BUILT_IN.includes(choice) || chosenRole !== undefined)
  const allows = $derived.by(() => {
    if (choice === '') return $t('members.admin.committee.group.allows_default')
    if (choice === 'helper') return $t('members.admin.committee.group.allows_helper')
    if (choice === 'initiative_member') return $t('members.admin.committee.group.allows_cards')
    if (chosenRole === undefined) return ''
    const rights = chosenRole.rights.map((r) => ($lang === 'en' ? r.labelEn : r.labelDe)).join(', ')
    return rights === '' ? $t('members.admin.committee.group.allows_nothing') : $t('members.admin.committee.group.allows_role', { rights })
  })

  async function save() {
    if (busy || choice === stored || !known) return
    busy = true
    error = ''
    const out = await attempt(`/api/rights/groups/${encodeURIComponent(unitId)}/member-role`, 'PATCH', { memberRoleKey: choice === '' ? null : choice }, $t, back)
    busy = false
    if (out.kind === 'step_up') return onStepUp(choice)
    back = false
    if (out.kind === 'error') {
      error = out.text
      return
    }
    await onSaved([$t('members.admin.committee.group.saved'), ...out.notices])
  }
</script>

<div class="mb-6 flex flex-col gap-2 rounded-xl border border-border p-4" lang={$lang}>
  <label class="text-sm font-semibold" for="group-member-role">{$t('members.admin.committee.group.title')}</label>
  <div class="flex flex-col gap-2 sm:flex-row">
    <select id="group-member-role" class={FIELD} bind:value={choice} disabled={busy}>
      <option value="">{$t('members.admin.committee.group.default')}</option>
      <option value="helper">{$t('members.admin.committee.group.helper')}</option>
      <option value="initiative_member">{$t('members.admin.committee.group.cards')}</option>
      {#each ownRoles as role (role.key)}
        <option value={role.key}>{label(role)}</option>
      {/each}
      {#if unlisted}
        <option value={stored} disabled>{$t('members.admin.committee.group.other')}</option>
      {/if}
    </select>
    <Button class={BUTTON} disabled={busy || choice === stored || !known} onclick={save}>{$t('members.admin.detail.save')}</Button>
  </div>
  {#if allows}
    <p class="text-sm text-ink-muted">{allows}</p>
  {/if}
  <p class="text-sm text-ink-muted">{$t('members.admin.committee.group.note')}</p>
  {#if error}
    <p class="text-sm text-rust" role="alert">{error}</p>
  {/if}
</div>
