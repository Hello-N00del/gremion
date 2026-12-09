<script lang="ts">
  import { invalidateAll } from '$app/navigation'
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import BindingPicker from '$lib/components/handover/BindingPicker.svelte'
  import ModuleSelection from '$lib/components/handover/ModuleSelection.svelte'
  import TrackAdminPanel from '$lib/components/handover/TrackAdminPanel.svelte'
  import { errorLabel } from '$lib/handover/meta'
  import type { BindingSelection } from '$lib/handover/track-card'
  import { createTrackClient } from '$lib/handover/track-client'
  import type { PageData } from './$types'

  // The admin page (the load refuses everyone but the install admin): create a track with its offices and
  // contributing modules, and change, archive or open each existing one. A track is bound to kernel ids; the
  // names the pickers show are the kernel's current ones.
  let { data }: { data: PageData } = $props()

  const client = createTrackClient()
  const reload = () => invalidateAll()

  let name = $state('')
  let description = $state('')
  let countersign = $state(false)
  let bindings = $state<BindingSelection[]>([])
  let contributing = $state<string[]>([])
  let busy = $state(false)
  let message = $state<{ kind: 'ok' | 'error'; text: string } | null>(null)
  // a new key empties the pickers after a track was created
  let generation = $state(0)

  async function create() {
    if (busy || name.trim() === '') return
    busy = true
    message = null
    try {
      const result = await client.createTrack({
        name: name.trim(),
        description: description.trim() === '' ? null : description.trim(),
        countersignRequired: countersign,
        bindings,
        modules: contributing,
      })
      if (!result.ok) {
        message = { kind: 'error', text: errorLabel(result.code) }
        return
      }
      message = { kind: 'ok', text: $t('handover.admin.created') }
      name = ''
      description = ''
      countersign = false
      bindings = []
      contributing = []
      generation += 1
      await reload()
    } catch {
      message = { kind: 'error', text: errorLabel(undefined) }
    } finally {
      busy = false
    }
  }
</script>

<PageTitle title={$t('handover.admin.title')} />

<div class="page-head">
  <div>
    <p class="admin-back"><a class="btn btn-sm handover-back" href="/handover">{$t('handover.track.back')}</a></p>
    <h1 class="page-title">{$t('handover.admin.title')}</h1>
    <div class="page-sub">{$t('handover.admin.intro')}</div>
  </div>
</div>

<form
  class="card card-pad admin-create"
  onsubmit={(e) => {
    e.preventDefault()
    void create()
  }}
>
  <h2 class="admin-heading">{$t('handover.admin.createHeading')}</h2>
  <label class="admin-label" for="new-track-name">{$t('handover.admin.name')}</label>
  <input id="new-track-name" class="admin-input" type="text" maxlength="120" required bind:value={name} disabled={busy} />
  <label class="admin-label" for="new-track-description">{$t('handover.admin.description')}</label>
  <textarea id="new-track-description" class="admin-input admin-text" rows="3" maxlength="2000" bind:value={description} disabled={busy}></textarea>
  <label class="admin-switch" for="new-track-countersign">
    <input id="new-track-countersign" type="checkbox" bind:checked={countersign} disabled={busy} />
    <span>{$t('handover.admin.countersign')}</span>
  </label>
  <p class="admin-help">{$t('handover.admin.countersignHelp')}</p>

  <h3 class="admin-sub">{$t('handover.admin.bindingsHeading')}</h3>
  <p class="admin-help">{$t('handover.admin.bindingsHelp')}</p>
  {#key generation}
    <BindingPicker units={data.units} roles={data.roles} selected={[]} disabled={busy} onchange={(next) => (bindings = next)} />
    <div class="admin-modules">
      <ModuleSelection modules={data.modules} selected={[]} disabled={busy} onchange={(next) => (contributing = next)} />
    </div>
  {/key}

  {#if message}
    <p class={message.kind === 'error' ? 'admin-error' : 'admin-ok'} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>
  {/if}
  <p class="admin-actions">
    <button type="submit" class="btn btn-primary admin-btn" disabled={busy || name.trim() === ''}>{$t('handover.admin.create')}</button>
  </p>
</form>

<h2 class="admin-heading admin-list-heading">{$t('handover.admin.tracksHeading')}</h2>
{#if data.tracks.length === 0}
  <p class="admin-help">{$t('handover.track.emptyAdmin')}</p>
{:else}
  <div class="admin-list">
    {#each data.tracks as track (track.id)}
      <TrackAdminPanel {track} units={data.units} roles={data.roles} modules={data.modules} onchanged={reload} />
    {/each}
  </div>
{/if}

<style>
  .admin-back {
    margin: 0 0 8px;
  }
  .handover-back {
    min-height: var(--touch-target-min);
  }
  .admin-create {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 16px;
  }
  .admin-heading {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .admin-list-heading {
    margin-top: 24px;
  }
  .admin-label {
    margin-top: 6px;
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .admin-input {
    font: inherit;
    font-size: 16px;
    min-height: var(--touch-target-min);
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    padding: 8px 10px;
    background: var(--surface);
    color: var(--ink);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
  }
  .admin-text {
    resize: vertical;
    min-height: 80px;
  }
  .admin-switch {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--touch-target-min);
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
    margin: 10px 0 0;
    font-size: 14px;
    font-weight: 600;
  }
  .admin-help {
    margin: 0 0 4px;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .admin-modules {
    margin-top: 10px;
  }
  .admin-actions {
    margin: 8px 0 0;
  }
  .admin-btn {
    min-height: var(--touch-target-min);
  }
  .admin-error {
    margin: 6px 0 0;
    font-size: 13px;
    color: var(--rust);
  }
  .admin-ok {
    margin: 6px 0 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .admin-list {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
</style>
