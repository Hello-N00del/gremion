<script lang="ts" module>
  /** What was typed, as it waits out the trip to the second factor. `parentId` is '' for a unit without a parent. */
  export interface CommitteeEdit {
    name: string
    parentId: string
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { lang, t } from '$lib/i18n'
  import { Dialog, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { Button } from '$lib/components/ui/button'
  import { BUTTON, FIELD, attempt } from '$lib/components/members/member-answers'

  let {
    unitId,
    kindLabel,
    currentName,
    currentParentId,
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
    parentId: initial && parents.some((p) => p.id === initial.parentId) ? initial.parentId : (currentParentId ?? ''),
  }))
  let name = $state(start.name)
  let parentId = $state(start.parentId)
  let back = $state(untrack(() => cameBack))
  let error = $state('')
  let busy = $state(false)

  const movable = $derived(parents.some((p) => p.id !== currentParentId))
  // only what was changed is sent: a parent sent unchanged would still be a move to the server
  const newName = $derived(name.trim() !== '' && name.trim() !== currentName.trim() ? name.trim() : null)
  const newParentId = $derived(movable && parentId !== '' && parentId !== currentParentId ? parentId : null)
  const ready = $derived(!busy && name.trim() !== '' && (newName !== null || newParentId !== null))

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!ready) return
    const renamedTo = newName
    const sent = { ...(renamedTo === null ? {} : { name: renamedTo }), ...(newParentId === null ? {} : { parentId: newParentId }) }
    busy = true
    error = ''
    const out = await attempt(`/api/governance/committees/${encodeURIComponent(unitId)}`, 'PATCH', sent, $t, back)
    busy = false
    if (out.kind === 'step_up') return onStepUp({ name, parentId })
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

    {#if hasRoom && newName !== null}
      <p class="text-sm text-ink-muted">{$t('members.admin.committee.edit.room_keeps_name')}</p>
    {/if}
    {#if error}
      <p class="text-sm text-rust" role="alert">{error}</p>
    {/if}

    <div class="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" class={BUTTON} disabled={busy} onclick={onClose}>{$t('members.new.cancel')}</Button>
      <Button type="submit" class={BUTTON} disabled={!ready}>{$t('members.admin.detail.save')}</Button>
    </div>
  </form>
</Dialog>
