<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { Button } from '$lib/components/ui/button'

  let { data }: { data: PageData } = $props()

  const ev = $derived(data.event)

  function fmt(d: Date | string): string {
    return new Intl.DateTimeFormat(currentIntlTag(), {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'Europe/Berlin'
    }).format(typeof d === 'string' ? new Date(d) : d)
  }

  const emailText = $derived(
    [
      $t('calendar.invitation', { summary: ev.summary }),
      $t('calendar.date', { date: fmt(ev.dtstart) }),
      ...(ev.location ? [$t('calendar.place3', { location: ev.location })] : []),
      ...(ev.description ? [$t('calendar.description2', { description: ev.description })] : []),
      '',
      $t('calendar.pleaseAddAttachedEvent')
    ].join('\n')
  )

  function copyEmail() {
    navigator.clipboard.writeText(emailText)
  }

  function downloadIcs() {
    const blob = new Blob([ev.icsData], { type: 'text/calendar' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${ev.summary}.ics`
    a.click()
    URL.revokeObjectURL(url)
  }
</script>

<PageTitle title={$t('calendar.summaryInvitation', { summary: ev.summary })} />

<div class="space-y-6 max-w-lg">
  <div>
    <a href="/calendar" class="text-sm text-ink-muted hover:underline">{$t('calendar.backCalendar')}</a>
    <h1 class="mt-2 text-2xl font-bold">{ev.summary}</h1>
  </div>

  <div class="rounded-lg border p-4 space-y-2 text-sm">
    <div><span class="font-medium">{$t('calendar.start2')}</span> {fmt(ev.dtstart)}</div>
    <div><span class="font-medium">{$t('elections.end')}</span> {fmt(ev.dtend)}</div>
    {#if ev.location}<div><span class="font-medium">{$t('calendar.place2')}</span> {ev.location}</div>{/if}
    {#if ev.description}<div><span class="font-medium">{$t('calendar.description')}</span> {ev.description}</div>{/if}
  </div>

  <div class="space-y-2">
    <p class="text-sm font-medium">{$t('calendar.emailTemplate')}</p>
    <textarea
      readonly
      class="w-full rounded-md border bg-surface-2 p-3 text-sm font-mono resize-none"
      rows={6}
      value={emailText}
    ></textarea>
    <div class="flex gap-2">
      <Button variant="outline" onclick={copyEmail}>{$t('calendar.copy')}</Button>
      <Button onclick={downloadIcs}>{$t('calendar.downloadCalendarFileIcs')}</Button>
    </div>
  </div>
</div>
