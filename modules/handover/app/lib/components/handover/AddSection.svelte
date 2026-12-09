<script lang="ts">
  import { t } from '$lib/i18n'
  import { FREE_SECTION_TYPE, GUIDED_SECTION_TYPES, errorLabel, sectionLabel, type SectionType } from '$lib/handover/meta'
  import { createTrackClient, type TrackClient } from '$lib/handover/track-client'

  // Adds a section to a playbook: one of the guided sections the playbook does not have yet (its title is the
  // catalogue name), or a free one with a title of the person's own. A new track starts with no sections at all,
  // so this is how a playbook gets its first. Only for a person who may edit; the route checks that again.
  // Module sections are the admin's and are not offered here.
  let {
    trackId,
    existing,
    client = createTrackClient(),
    oncreated,
  }: {
    trackId: string
    /** The section types the playbook already has. */
    existing: readonly string[]
    client?: TrackClient
    oncreated: () => void
  } = $props()

  const uid = $props.id()
  const offered = $derived<SectionType[]>([...GUIDED_SECTION_TYPES.filter((type) => !existing.includes(type)), FREE_SECTION_TYPE])

  let chosen = $state<string>('')
  let title = $state('')
  let busy = $state(false)
  let failure = $state<string | null>(null)

  // the first offered type until the person picks one (the offer shrinks as sections are added)
  const kind = $derived<SectionType>(offered.find((type) => type === chosen) ?? offered[0]!)
  const free = $derived(kind === FREE_SECTION_TYPE)
  const ready = $derived(!busy && (!free || title.trim() !== ''))

  async function add() {
    if (!ready) return
    busy = true
    failure = null
    try {
      const result = free
        ? await client.createSection(trackId, { sourceKind: 'free', sectionType: FREE_SECTION_TYPE, title: title.trim() })
        : await client.createSection(trackId, { sourceKind: 'guided', sectionType: kind, title: sectionLabel(kind) })
      if (!result.ok) {
        failure = errorLabel(result.code)
        return
      }
      title = ''
      chosen = ''
      oncreated()
    } catch {
      failure = errorLabel(undefined)
    } finally {
      busy = false
    }
  }
</script>

<form
  class="add-section"
  onsubmit={(e) => {
    e.preventDefault()
    void add()
  }}
>
  <label class="add-label" for="{uid}-type">{$t('handover.track.addType')}</label>
  <select id="{uid}-type" class="add-input" value={kind} disabled={busy} onchange={(e) => (chosen = e.currentTarget.value)}>
    {#each offered as type (type)}
      <option value={type}>{sectionLabel(type)}</option>
    {/each}
  </select>

  {#if free}
    <label class="add-label" for="{uid}-title">{$t('handover.track.addTitle')}</label>
    <input id="{uid}-title" class="add-input" type="text" maxlength="200" bind:value={title} disabled={busy} />
  {/if}

  {#if failure}
    <p class="add-error" role="alert">{failure}</p>
  {/if}

  <p class="add-actions">
    <button type="submit" class="btn add-btn" disabled={!ready}>{$t('handover.track.addSection')}</button>
  </p>
</form>

<style>
  .add-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
  }
  .add-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .add-input {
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
  .add-error {
    margin: 0;
    font-size: 13px;
    color: var(--rust);
  }
  .add-actions {
    margin: 4px 0 0;
  }
  .add-btn {
    min-height: var(--touch-target-min);
  }
</style>
