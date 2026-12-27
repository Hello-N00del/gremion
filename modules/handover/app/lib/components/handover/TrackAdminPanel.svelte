<script lang="ts">
  import { untrack } from 'svelte'
  import { t } from '$lib/i18n'
  import { errorLabel } from '$lib/handover/meta'
  import { bindingLabel, selectionOf, type BindingCard, type BindingSelection, type RoleOption, type TrackCard, type UnitOption } from '$lib/handover/track-card'
  import { createTrackClient, type CallResult, type TrackClient } from '$lib/handover/track-client'
  import BindingPicker from './BindingPicker.svelte'
  import ModuleSelection from './ModuleSelection.svelte'
  import { goToSignInAgain, signInAgainDone } from '$lib/auth/sign-in-again'

  // The admin's controls for one track: the countersignature switch, the offices it applies to, the modules that
  // contribute, and archiving (one way, so it asks first). Every change goes through the track routes, which are
  // the admin's alone; an archived track is shown and cannot be changed. A refusal shows its message and leaves
  // what the person chose in place. `onchanged` tells the page to reload its data after a change that took.
  let {
    track,
    units,
    roles,
    modules,
    client = createTrackClient(),
    onchanged,
  }: {
    track: TrackCard
    units: readonly UnitOption[]
    roles: readonly RoleOption[]
    modules: readonly string[]
    client?: TrackClient
    onchanged: () => void
  } = $props()

  const uid = $props.id()

  let countersign = $state(untrack(() => track.countersignRequired))
  // the track's bindings that still exist in the kernel: the picker does not offer a gone office, so it must not be
  // sent either (a save would be refused as unknown_role and nothing on screen could be unticked)
  const offered = (b: BindingSelection): boolean => (b.kind === 'role' ? roles.some((r) => r.id === b.roleId) : units.some((u) => u.id === b.orgUnitId))
  // ... but a binding to an office that is gone is not dropped quietly: it is listed, with the note that saving removes it
  const gone: BindingCard[] = $derived(track.bindings.filter((b) => selectionOf([b]).some((s) => !offered(s))))
  let bindings = $state<BindingSelection[]>(untrack(() => selectionOf(track.bindings).filter(offered)))
  let contributing = $state<string[]>(untrack(() => [...track.modules]))
  let busy = $state(false)
  let confirming = $state(false)
  let message = $state<{ kind: 'ok' | 'error'; text: string } | null>(null)

  /** Runs one call: one at a time, a refusal as a message, a success as `onchanged` (and `onok` before it). */
  async function run(call: () => Promise<CallResult<unknown>>, onok?: () => void): Promise<boolean> {
    if (busy) return false
    busy = true
    message = null
    try {
      const result = await call()
      if (!result.ok) {
        if (result.code === 'SIGN_IN_AGAIN') {
          goToSignInAgain()
          return false
        }
        message = { kind: 'error', text: errorLabel(result.code) }
        return false
      }
      message = { kind: 'ok', text: $t('handover.admin.saved') }
      onok?.()
      onchanged()
      return true
    } catch {
      message = { kind: 'error', text: errorLabel(undefined) }
      return false
    } finally {
      busy = false
    }
  }

  async function toggleCountersign(next: boolean) {
    countersign = next
    const done = await run(() => client.setCountersign(track.id, next))
    if (!done) countersign = !next
  }
</script>

<section class="admin-track card card-pad" aria-labelledby="{uid}-name">
  <header class="admin-head">
    <h3 id="{uid}-name" class="admin-name">{track.name}</h3>
    {#if track.archived}<span class="admin-mark">{$t('handover.track.archived')}</span>{/if}
    <a class="btn btn-sm admin-open" href="/handover/tracks/{track.id}">{$t('handover.track.open')}</a>
  </header>

  {#if !track.archived}
    <label class="admin-switch" for="{uid}-countersign">
      <input id="{uid}-countersign" type="checkbox" checked={countersign} disabled={busy} onchange={(e) => toggleCountersign(e.currentTarget.checked)} />
      <span>{$t('handover.admin.countersign')}</span>
    </label>
    <p class="admin-help">{$t('handover.admin.countersignHelp')}</p>

    <h4 class="admin-sub">{$t('handover.admin.bindingsHeading')}</h4>
    <p class="admin-help">{$t('handover.admin.bindingsHelp')}</p>
    {#if gone.length > 0}
      <ul class="admin-gone">
        {#each gone as b (b.id)}<li>{bindingLabel(b, $t)}</li>{/each}
      </ul>
      <p class="admin-help" role="note">{$t('handover.admin.bindingsGoneNote')}</p>
    {/if}
    <BindingPicker {units} {roles} selected={bindings} disabled={busy} onchange={(next) => (bindings = next)} />
    <p class="admin-actions">
      <button type="button" class="btn admin-btn" disabled={busy} onclick={() => run(() => client.setBindings(track.id, bindings))}>{$t('handover.admin.bindingsSave')}</button>
    </p>

    <ModuleSelection {modules} selected={contributing} disabled={busy} onchange={(next) => (contributing = next)} />
    <p class="admin-actions">
      <button type="button" class="btn admin-btn" disabled={busy} onclick={() => run(() => client.setModules(track.id, contributing))}>{$t('handover.admin.modulesSave')}</button>
    </p>

    {#if confirming}
      <p class="admin-confirm">{$t('handover.admin.archiveConfirm')}</p>
      <p class="admin-actions">
        <button type="button" class="btn btn-danger admin-btn" disabled={busy} onclick={() => run(() => client.archive(track.id), () => { signInAgainDone(); confirming = false })}>{$t('handover.admin.archiveYes')}</button>
        <button type="button" class="btn admin-btn" disabled={busy} onclick={() => (confirming = false)}>{$t('handover.common.cancel')}</button>
      </p>
    {:else}
      <p class="admin-actions">
        <button type="button" class="btn admin-btn" disabled={busy} onclick={() => (confirming = true)}>{$t('handover.admin.archive')}</button>
      </p>
    {/if}

    {#if message}
      <p class={message.kind === 'error' ? 'admin-error' : 'admin-ok'} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>
    {/if}
  {/if}
</section>

<style>
  .admin-track {
    min-width: 0;
  }
  .admin-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .admin-name {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .admin-mark {
    padding: 2px 8px;
    font-size: 12px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .admin-open {
    min-height: var(--touch-target-min);
    margin-left: auto;
  }
  .admin-switch {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--touch-target-min);
    margin-top: 8px;
    font-size: 14px;
    cursor: pointer;
  }
  .admin-switch input {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    accent-color: var(--accent);
  }
  .admin-sub {
    margin: 14px 0 2px;
    font-size: 14px;
    font-weight: 600;
  }
  .admin-help {
    margin: 0 0 6px;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .admin-gone {
    margin: 0 0 6px;
    padding-left: 20px;
    font-size: 13px;
    color: var(--rust);
    overflow-wrap: anywhere;
  }
  .admin-actions {
    margin: 10px 0 0;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .admin-btn {
    min-height: var(--touch-target-min);
  }
  .admin-confirm {
    margin: 14px 0 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  .admin-error {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--rust);
  }
  .admin-ok {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
</style>
