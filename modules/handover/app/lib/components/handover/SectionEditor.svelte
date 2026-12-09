<script lang="ts">
  import { untrack } from 'svelte'
  import { t } from '$lib/i18n'
  import { errorLabel } from '$lib/handover/meta'
  import { sectionHeading } from '$lib/handover/track-card'
  import type { CallResult } from '$lib/handover/track-client'

  // Edits one section of a playbook. It saves through `onsave` and closes through `onclose` on success; a refusal
  // (a text that looks like a secret, an archived track, an outage) is shown as its message and the typed text
  // STAYS, so nothing the person wrote is lost. While a save runs the button is disabled: a double click saves
  // once. The access section says in plain words never to enter a password: the leaf's guard refuses what looks
  // like one, but it is a guard, not a promise.
  let {
    section,
    onsave,
    onclose,
  }: {
    section: { id: string; sectionType: string; sourceKind: 'module' | 'guided' | 'free'; title: string; body: string | null }
    onsave: (patch: { body: string | null; title?: string }) => Promise<CallResult<unknown>>
    onclose: () => void
  } = $props()

  const uid = $props.id()
  const renamable = $derived(section.sourceKind === 'free')
  const heading = $derived(sectionHeading(section))

  // the draft starts from the saved text and is the person's own from then on
  let body = $state(untrack(() => section.body ?? ''))
  let title = $state(untrack(() => section.title))
  let busy = $state(false)
  let failure = $state<string | null>(null)

  async function save() {
    if (busy) return
    busy = true
    failure = null
    try {
      const patch: { body: string | null; title?: string } = { body: body.trim() === '' ? null : body }
      if (renamable) patch.title = title
      const result = await onsave(patch)
      if (result.ok) {
        onclose()
        return
      }
      failure = errorLabel(result.code)
    } catch {
      failure = errorLabel(undefined)
    } finally {
      busy = false
    }
  }
</script>

<form
  class="section-editor"
  onsubmit={(e) => {
    e.preventDefault()
    void save()
  }}
>
  {#if renamable}
    <label class="handover-label" for="{uid}-title">{$t('handover.admin.name')}</label>
    <input id="{uid}-title" class="handover-input" type="text" maxlength="200" bind:value={title} disabled={busy} />
  {/if}

  <label class="handover-label" for="{uid}-body">{$t('handover.track.editorLabel', { title: heading })}</label>
  {#if section.sectionType === 'access_credentials'}
    <p id="{uid}-help" class="handover-help">{$t('handover.track.access.help')}</p>
  {/if}
  <textarea
    id="{uid}-body"
    class="handover-input handover-text"
    rows="6"
    maxlength="20000"
    aria-describedby={section.sectionType === 'access_credentials' ? `${uid}-help` : undefined}
    bind:value={body}
    disabled={busy}
  ></textarea>

  {#if failure}
    <p class="handover-error" role="alert">{failure}</p>
  {/if}

  <div class="handover-actions">
    <button type="submit" class="btn btn-primary handover-btn" disabled={busy}>{busy ? $t('handover.track.saving') : $t('handover.common.save')}</button>
    <button type="button" class="btn handover-btn" onclick={() => onclose()} disabled={busy}>{$t('handover.common.cancel')}</button>
  </div>
</form>

<style>
  .section-editor {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .handover-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .handover-help {
    margin: 0;
    padding: 8px 10px;
    font-size: 13px;
    color: var(--ink-2);
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .handover-input {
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
  .handover-text {
    resize: vertical;
    min-height: 120px;
  }
  .handover-error {
    margin: 0;
    font-size: 13px;
    color: var(--rust);
  }
  .handover-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .handover-btn {
    min-height: var(--touch-target-min);
  }
</style>
