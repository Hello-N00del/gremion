<script lang="ts">
  import { t } from '$lib/i18n'
  interface Props { auditUrl: string }
  let { auditUrl }: Props = $props()
</script>

<div class="rounded-lg border border-border bg-surface p-8 text-center space-y-4">
  <div class="text-4xl" aria-hidden="true">✓</div>
  <h2 class="text-lg font-semibold">{$t('ballot.voteCast')}</h2>
  <p class="text-sm text-ink-muted">
    {$t('ballot.voteHasBeenEncrypted')}
  </p>
  {#if auditUrl}
    <a href={auditUrl} target="_blank" rel="noopener noreferrer" class="inline-block text-sm text-accent hover:underline">
      {$t('ballot.verifyBallotCryptographically')}
    </a>
  {/if}
</div>
