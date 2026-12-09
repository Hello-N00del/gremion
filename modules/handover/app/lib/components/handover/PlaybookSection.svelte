<script lang="ts">
  import { untrack } from 'svelte'
  import { t } from '$lib/i18n'
  import { sectionHeading, type SectionCard } from '$lib/handover/track-card'
  import { createTrackClient, type TrackClient } from '$lib/handover/track-client'
  import SectionEditor from './SectionEditor.svelte'

  // One section of a playbook: its heading, whether it is required, its text, and (for a person who may edit it)
  // an editor. A module section is filled by the module at the handover; only the admin edits the note on it.
  // The saved text is shown from the answer of the save, so the page does not wait for a reload.
  let {
    section,
    trackId,
    canEdit,
    admin,
    client = createTrackClient(),
  }: {
    section: SectionCard
    trackId: string
    /** The service's rule for the track (not archived, admin or a member of a bound unit). */
    canEdit: boolean
    admin: boolean
    client?: TrackClient
  } = $props()

  // what the page loaded, until a save replaces it
  let saved = $state<{ title: string; body: string | null } | null>(null)
  let editing = $state(false)
  const shown = $derived({ ...section, ...saved })
  const mayEdit = $derived(canEdit && (section.sourceKind !== 'module' || admin))
  const moduleLabel = $derived(section.moduleId ? $t(`handover.track.module.${section.moduleId}`) : '')

  async function save(patch: { body: string | null; title?: string }) {
    const result = await client.saveSection(trackId, section.id, patch)
    if (result.ok) saved = { title: result.data.title, body: result.data.body }
    return result
  }

  // a section that changes under us (the page reloaded its data) drops the local copy of the old save
  $effect(() => {
    void section.body
    void section.title
    untrack(() => (saved = null))
  })
</script>

<section class="playbook-section" aria-labelledby="sec-{section.id}">
  <header class="playbook-head">
    <h3 id="sec-{section.id}" class="playbook-title">{sectionHeading(shown)}</h3>
    {#if section.required}<span class="playbook-badge">{$t('handover.track.sectionRequired')}</span>{/if}
    {#if mayEdit && !editing}
      <button type="button" class="btn btn-sm playbook-btn" onclick={() => (editing = true)}>{$t('handover.track.edit')}</button>
    {/if}
  </header>

  {#if section.sourceKind === 'module' && moduleLabel}
    <p class="playbook-note">{$t('handover.track.sectionFromModule', { module: moduleLabel })}</p>
  {/if}

  {#if editing}
    <SectionEditor section={shown} onsave={save} onclose={() => (editing = false)} />
  {:else if shown.body}
    <p class="playbook-body">{shown.body}</p>
  {:else}
    <p class="playbook-empty">{$t('handover.track.sectionEmpty')}</p>
  {/if}
</section>

<style>
  .playbook-section {
    padding: 14px 0;
    border-top: 1px solid var(--border);
    min-width: 0;
  }
  .playbook-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .playbook-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .playbook-badge {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-muted);
  }
  .playbook-btn {
    min-height: var(--touch-target-min);
    margin-left: auto;
  }
  .playbook-note {
    margin: 6px 0 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .playbook-body {
    margin: 8px 0 0;
    font-size: 14px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .playbook-empty {
    margin: 8px 0 0;
    font-size: 13px;
    color: var(--ink-faint);
  }
</style>
