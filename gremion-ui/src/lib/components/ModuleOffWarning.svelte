<script lang="ts">
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import { lang, t } from '$lib/i18n'
  import { formatDate } from '$lib/i18n/format'
  import { confirmationMatches } from '$lib/modules/catalogue-map'
  import { fillText } from '$lib/modules/fill-text'
  import type { ModuleDeletionPreview } from '$lib/modules/switch-preview'

  // The red warning before a module is switched OFF: what is deleted, how long it stays recoverable and when
  // it is gone for good, what is kept regardless, and a typed-name confirmation. The confirm button is a
  // convenience: the server compares the phrase again (NFC-exact, case-sensitive, no trimming) and queues
  // nothing on a mismatch.
  //
  // A null graceDays (switch-off not available) renders a neutral notice and NO confirm button, never a
  // sentence that promises removal. The retained sentence appears only when something is retained.
  let {
    preview,
    busy,
    error,
    onconfirm,
    oncancel,
  }: {
    preview: ModuleDeletionPreview
    busy: boolean
    error: string | null
    onconfirm: (typed: string) => void
    oncancel: () => void
  } = $props()

  const uid = $props.id()
  const titleId = `${uid}-title`
  const inputId = `${uid}-confirm`

  let typed = $state('')
  const available = $derived(preview.graceDays !== null)
  const matches = $derived(confirmationMatches(typed, preview.confirmPhrase))

  // Escape closes the dialog. It sits inline in the page, not in a modal, so the listener is on the window:
  // focus is on the page, in the name field, or nowhere (the button that opened it is gone). Not while the
  // request is in flight (the cancel button is disabled then as well), and not for an Escape that belongs to
  // an input method composition.
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing || busy || e.defaultPrevented) return
    oncancel()
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  role="alertdialog"
  aria-labelledby={titleId}
  lang={$lang}
  class="space-y-4 rounded-lg border border-rust/50 bg-rust-soft p-4 text-rust-ink"
>
  <h3 id={titleId} class="text-base font-semibold text-rust">
    {fillText($t('settings.modules.warn.title'), { module: preview.moduleLabel })}
  </h3>

  {#if !available}
    <p class="text-sm">{$t('settings.modules.warn.notYet')}</p>
    <div class="flex justify-end">
      <Button variant="outline" onclick={oncancel}>{$t('settings.modules.warn.close')}</Button>
    </div>
  {:else}
    <div class="space-y-1">
      <p class="text-sm font-medium">{$t('settings.modules.warn.deletes')}</p>
      <ul class="list-disc space-y-0.5 pl-5 text-sm">
        {#each preview.deletes as item (item.key)}
          <li>
            <!-- The item names and units come from the server in German; the all-data item and its sentence are catalogue text. -->
            <span lang={item.key === 'all' ? undefined : 'de'}>{item.label}</span>:
            {#if item.count === null}{$t('settings.modules.warn.allData')}{:else}<span lang="de">{`${item.count} ${item.unit}`.trim()}</span>{/if}
          </li>
        {/each}
      </ul>
    </div>

    <p class="text-sm">
      {fillText($t('settings.modules.warn.grace'), { days: preview.graceDays ?? 0 })}
      {#if preview.finalDeletionAt}
        {fillText($t('settings.modules.warn.final'), { date: formatDate(preview.finalDeletionAt, $lang) })}
      {/if}
      {#if preview.recoverable}
        {$t('settings.modules.warn.recoverable')}
      {/if}
    </p>

    {#if preview.retained.length > 0}
      <div class="space-y-1">
        <p class="text-sm font-medium">{$t('settings.modules.warn.retained')}</p>
        <ul class="list-disc space-y-0.5 pl-5 text-sm">
          {#each preview.retained as item (item.key)}
            <li lang={item.lang}>{item.basis ? `${item.label} (${item.basis})` : item.label}</li>
          {/each}
        </ul>
      </div>
    {/if}

    <div class="space-y-1">
      <Label for={inputId}>{fillText($t('settings.modules.warn.inputLabel'), { module: preview.confirmPhrase })}</Label>
      <Input id={inputId} bind:value={typed} autocomplete="off" spellcheck={false} />
    </div>

    {#if error}
      <p role="alert" class="text-sm font-medium text-rust">{error}</p>
    {/if}

    <div class="flex justify-end gap-2">
      <Button variant="outline" disabled={busy} onclick={oncancel}>{$t('settings.modules.warn.cancel')}</Button>
      <Button variant="destructive" disabled={busy || !matches} onclick={() => onconfirm(typed)}>
        {$t('settings.modules.warn.confirm')}
      </Button>
    </div>
  {/if}
</div>
