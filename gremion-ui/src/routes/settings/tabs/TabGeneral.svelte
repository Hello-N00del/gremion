<script lang="ts">
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import { lang, t } from '$lib/i18n'
  import { currentIntlTag } from '$lib/i18n/format'
  import Icon from '$lib/components/ui/Icon.svelte'

  export let org: { name: string; domain: string; logo_path: string | null }
  /**
   * What the customer is called when it has no long name: a customer made by the panel carries only
   * the short name (brand.org_short), the same one the sidebar shows. It fills the field so the form
   * is not blank, but it is never written back as the long name unless the person types it.
   */
  export let fallbackName = ''
  /** The months the winter and the summer semester start (config brand.term_months); null: not set, the portal shows the static label. */
  export let termMonths: { winter: number; summer: number } | null = null

  // The month names in the language of the page (Intl, so no list of words to keep in step).
  const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString(currentIntlTag(), { month: 'long' }))

  const initialName = org.name || fallbackName
  let name = initialName
  // '' = not set. Once a customer has months they can be changed but not removed (a PATCH cannot unset a key).
  let winter = termMonths ? String(termMonths.winter) : ''
  let summer = termMonths ? String(termMonths.summer) : ''
  let saving = false
  let saved = false
  let error = ''

  async function save() {
    // The name is required only once the person has changed it: saving the months of a customer that
    // has no long name must work, and must not rename the customer to its short name.
    const nameEdited = name.trim() !== initialName.trim()
    if (nameEdited && !name.trim()) {
      error = $t('settings.general.org.name.required')
      return
    }
    const sendName = org.name !== '' || nameEdited
    // both months or neither; two different ones (the server holds the same rule)
    if ((winter === '') !== (summer === '') || (winter !== '' && winter === summer)) {
      error = $t('settings.semesterStartWinterSummer')
      return
    }
    saving = true
    saved = false
    error = ''
    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        // #168: Organisation owns BRANDING only. The public domain is the single
        // responsibility of Dienste & Portal (TabServices.savePortalUrl); we pass
        // the current org.domain through unchanged so a name-only save never
        // clobbers the canonical value.
        // brand is sent only when both months are set, so a customer without months cannot be given any by accident
        body: JSON.stringify({
          org: { ...(sendName ? { name: name.trim() } : {}), domain: org.domain, logo_path: org.logo_path },
          ...(winter !== '' ? { brand: { term_months: { winter: Number(winter), summer: Number(summer) } } } : {}),
        }),
      })
      if (!res.ok) {
        const body = await res.json()
        error = body.error ?? $t('settings.general.saveError')
        return
      }
      saved = true
      setTimeout(() => { saved = false }, 3000)
    } catch {
      error = $t('settings.general.connError')
    } finally {
      saving = false
    }
  }
</script>

<div class="space-y-8 py-4">
  <!-- Organisation — branding only (#168) -->
  <section class="space-y-4 max-w-lg">
    <h2 class="text-base font-semibold text-ink" lang={$lang}>{$t('settings.org.branding.title')}</h2>
    <p class="text-xs text-ink-muted" lang={$lang}>{$t('settings.org.branding.sub')}</p>

    <form class="space-y-4" onsubmit={(e) => { e.preventDefault(); save() }}>
      <div class="space-y-1.5">
        <Label for="g-name"><span lang={$lang}>{$t('settings.general.org.name')}</span></Label>
        <Input id="g-name" bind:value={name} maxlength={200} />
      </div>

      <!-- The sidebar's semester label ("WiSe 26/27", "SoSe 27") is computed from these two months and today's date. -->
      <div class="space-y-1.5">
        <Label for="g-term-winter">{$t('settings.winterSemesterStarts')}</Label>
        <select id="g-term-winter" bind:value={winter} class="h-10 w-full rounded-md border border-border bg-paper px-3 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          {#if !termMonths}<option value="">{$t('settings.notSet')}</option>{/if}
          {#each MONTHS as month, i (month)}<option value={String(i + 1)}>{month}</option>{/each}
        </select>
      </div>
      <div class="space-y-1.5">
        <Label for="g-term-summer">{$t('settings.summerSemesterStarts')}</Label>
        <select id="g-term-summer" bind:value={summer} aria-describedby="g-term-hint" class="h-10 w-full rounded-md border border-border bg-paper px-3 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          {#if !termMonths}<option value="">{$t('settings.notSet')}</option>{/if}
          {#each MONTHS as month, i (month)}<option value={String(i + 1)}>{month}</option>{/each}
        </select>
        <p id="g-term-hint" class="text-xs text-ink-muted">{$t('settings.portalUsesCalculateSemester')}</p>
      </div>

      {#if error}
        <p class="text-sm text-rust" role="alert">{error}</p>
      {/if}

      <div class="flex items-center gap-3">
        <Button type="submit" disabled={saving}>
          <span lang={$lang}>{saving ? $t('settings.general.saving') : $t('settings.general.save')}</span>
        </Button>
        {#if saved}
          <span class="flex items-center gap-1 text-sm text-green-600" role="status" lang={$lang}>
            <Icon name="check" size={16} />
            {$t('settings.general.saved')}
          </span>
        {/if}
      </div>
    </form>

    <!-- Cross-ref: the public domain is owned by Dienste & Portal (#168) -->
    <p class="flex items-start gap-2 rounded-lg bg-accent/5 px-3 py-2.5 text-xs text-ink-muted">
      <Icon name="info" size={15} class="mt-px shrink-0 text-accent" />
      <span>
        {$t('settings.the')} <strong class="font-semibold text-ink">{$t('settings.publicDomain')}</strong> {$t('settings.managedUnder')}
        <strong class="font-semibold text-ink">{$t('settings.section.dienste')}</strong> {$t('settings.notHere')}
      </span>
    </p>
  </section>
</div>
