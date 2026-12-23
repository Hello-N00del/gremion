<script lang="ts">
  // Shown when the person came back from the second sign-in and the server still asks for it: nothing was saved, and going
  // there again is their choice.
  import { Button } from '$lib/components/ui/button'
  import { t } from '$lib/i18n'

  let { onagain }: { onagain: () => void } = $props()
</script>

<div class="mb-3 flex flex-wrap items-center gap-2">
  <p class="text-sm text-rust" role="alert">{$t('members.admin.roles.stepUpMissing')}</p>
  <Button type="button" variant="outline" size="sm" onclick={onagain}>{$t('members.admin.roles.stepUpAgain')}</Button>
</div>
