<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData, ActionData } from './$types'
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'

  let { data, form }: { data: PageData; form: ActionData } = $props()
</script>

<PageTitle title={$t('members.newMinutes3', { name: data.committee.name })} />

<div class="max-w-lg space-y-6">
  <h2 class="text-xl font-semibold">{$t('members.newMinutes2')}</h2>

  {#if form?.error}
    <p class="text-sm text-rust">{form.error}</p>
  {/if}

  <form method="POST" class="space-y-4">
    <div class="space-y-1">
      <Label for="title">{$t('members.title2')}</Label>
      <Input id="title" name="title" placeholder={$t('members.eGGeneralAssembly')} required />
    </div>
    <div class="space-y-1">
      <Label for="meetingDate">{$t('members.meetingDate')}</Label>
      <Input id="meetingDate" name="meetingDate" type="date" required />
    </div>
    <div class="space-y-1">
      <Label for="location">{$t('members.placeOptional')}</Label>
      <Input id="location" name="location" placeholder={$t('members.eGRoomA204')} />
    </div>
    <div class="flex gap-2">
      <Button type="submit">{$t('members.createMinutes')}</Button>
      <Button variant="ghost" href="../protokolle">{$t('members.new.cancel')}</Button>
    </div>
  </form>
</div>
