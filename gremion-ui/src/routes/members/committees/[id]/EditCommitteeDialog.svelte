<script lang="ts" module>
  import type { Visibility } from '$lib/components/members/VisibilityChoice.svelte'

  /** What was changed, as it waits out the trip to the second factor: each field is there only when it was changed. */
  export interface CommitteeEdit {
    name?: string
    parentId?: string
    visibility?: Visibility
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { lang, t } from '$lib/i18n'
  import { Dialog, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { Button } from '$lib/components/ui/button'
  import { BUTTON, FIELD, attempt } from '$lib/components/members/member-answers'
  import VisibilityChoice from '$lib/components/members/VisibilityChoice.svelte'

  let {
    unitId,
    kindLabel,
    currentName,
    currentParentId,
    currentVisibility,
    publishedMinutes,
    parents = [],
    hasRoom = false,
    initial,
    cameBack = false,
    onClose,
    onSaved,
    onStepUp,
  }: {
    unitId: string
    /** what the unit is called in running text */
    kindLabel: string
    currentName: string
    currentParentId: string | null
    currentVisibility: Visibility
    /** the unit's published minutes: what a change of the visibility brings to the portal or takes from it */
    publishedMinutes?: number
    /** the units it can sit under, the one it sits under included; empty: no move is offered */
    parents?: { id: string; name: string }[]
    hasRoom?: boolean
    initial?: CommitteeEdit
    /** Back from the second factor: a new refusal is said, not followed. */
    cameBack?: boolean
    onClose: () => void
    onSaved: (saved: { renamedTo: string | null; notices: string[] }) => void | Promise<void>
    onStepUp: (input: CommitteeEdit) => void
  } = $props()

  // The dialog is mounted when it opens, so its fields start from what it was opened with.
  const start = untrack(() => ({
    name: initial?.name ?? currentName,
    // a choice that is no longer offered gives way to the parent the unit has
    parentId: initial?.parentId !== undefined && parents.some((p) => p.id === initial.parentId) ? initial.parentId : (currentParentId ?? ''),
    visibility: initial?.visibility ?? currentVisibility,
  }))
  let name = $state(start.name)
  let parentId = $state(start.parentId)
  let visibility = $state<Visibility>(start.visibility)
  // the clear yes for opening: never carried over, not by a reload and not by another choice
  let confirmed = $state(false)
  let back = $state(untrack(() => cameBack))
  let error = $state('')
  let busy = $state(false)

  const movable = $derived(parents.some((p) => p.id !== currentParentId))
  // only what was changed is sent: a parent sent unchanged would still be a move to the server
  const newName = $derived(name.trim() !== '' && name.trim() !== currentName.trim() ? name.trim() : null)
  const newParentId = $derived(movable && parentId !== '' && parentId !== currentParentId ? parentId : null)
  const newVisibility = $derived(visibility !== currentVisibility ? visibility : null)
  const opens = $derived(newVisibility === 'all_members')
  const changed = $derived(newName !== null || newParentId !== null || newVisibility !== null)
  const ready = $derived(!busy && name.trim() !== '' && changed && (!opens || confirmed))
  $effect(() => {
    if (!opens) confirmed = false
  })

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!ready) return
    const renamedTo = newName
    const sent = {
      ...(renamedTo === null ? {} : { name: renamedTo }),
      ...(newParentId === null ? {} : { parentId: newParentId }),
      ...(newVisibility === null ? {} : { visibility: newVisibility }),
    }
    busy = true
    error = ''
    const out = await attempt(`/api/governance/committees/${encodeURIComponent(unitId)}`, 'PATCH', sent, $t, back)
    busy = false
    // what was not changed stays behind: somebody else may set it in the meantime, and coming back must not set it back
    if (out.kind === 'step_up') return onStepUp({ name: newName ?? undefined, parentId: newParentId ?? undefined, visibility: newVisibility ?? undefined })
    back = false
    if (out.kind === 'error') {
      error = out.text
      return
    }
    await onSaved({ renamedTo, notices: out.notices })
  }
</script>

<Dialog open onClose={() => { if (!busy) onClose() }} lang={$lang}>
  <DialogHeader>
    <DialogTitle>{$t('members.admin.committee.edit.title', { kindLabel })}</DialogTitle>
  </DialogHeader>

  <form class="flex min-w-0 flex-col gap-4" onsubmit={save}>
    <div class="flex flex-col gap-1">
      <label class="text-sm font-medium" for="edit-committee-name">{$t('members.admin.committee.edit.name')}</label>
      <input id="edit-committee-name" type="text" class={FIELD} bind:value={name} required maxlength="200" autocomplete="off" disabled={busy} />
    </div>

    {#if movable}
      <div class="flex flex-col gap-1">
        <label class="text-sm font-medium" for="edit-committee-parent">{$t('members.parentUnit')}</label>
        <select id="edit-committee-parent" class={FIELD} bind:value={parentId} disabled={busy}>
          {#each parents as p (p.id)}
            <option value={p.id}>{p.name}</option>
          {/each}
        </select>
      </div>
    {/if}

    <VisibilityChoice id="edit-committee-visibility" bind:value={visibility} disabled={busy} />

    <!-- What a change does, said before it is saved. The status region is there before anything is chosen: a screen reader reads out what appears in a
         region it already knows. The tick is outside it, so that the region holds the sentences alone. -->
    <div class={newVisibility === null ? 'sr-only' : 'flex flex-col gap-2 rounded-md border border-border-strong p-3 text-sm'}>
      <div id="edit-committee-effects" role="status" class="flex flex-col gap-2">
        {#if opens}
          <p>{$t('members.admin.committee.visibility.opens_app')}</p>
          <p>{$t('members.admin.committee.visibility.opens_portal')}</p>
          {#if publishedMinutes !== undefined}
            <p>{$t('members.admin.committee.visibility.opens_minutes', { count: publishedMinutes })}</p>
          {/if}
        {:else if newVisibility !== null}
          <p>{$t('members.admin.committee.visibility.closes_app')}</p>
          {#if publishedMinutes !== undefined}
            <p>{$t('members.admin.committee.visibility.closes_minutes', { count: publishedMinutes })}</p>
          {/if}
          <p>{$t('members.admin.committee.visibility.closes_portal')}</p>
          <p>{$t('members.admin.committee.visibility.closes_copies')}</p>
        {/if}
      </div>
      {#if opens}
        <label class="flex items-center gap-2 font-medium max-sm:min-h-[var(--touch-target-min)]">
          <input type="checkbox" aria-label={$t('members.admin.committee.visibility.opens_confirm')} aria-describedby="edit-committee-effects" bind:checked={confirmed} disabled={busy} />
          {$t('members.admin.committee.visibility.opens_confirm')}
        </label>
      {/if}
    </div>

    {#if hasRoom && newName !== null}
      <p class="text-sm text-ink-muted">{$t('members.admin.committee.edit.room_keeps_name')}</p>
    {/if}
    {#if error}
      <p class="text-sm text-rust" role="alert">{error}</p>
    {/if}

    <div class="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" class={BUTTON} disabled={busy} onclick={onClose}>{$t('members.new.cancel')}</Button>
      <Button type="submit" class={BUTTON} disabled={!ready} aria-describedby={newVisibility === null ? undefined : 'edit-committee-effects'}>{$t('members.admin.detail.save')}</Button>
    </div>
  </form>
</Dialog>
