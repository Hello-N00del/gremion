<script lang="ts">
  // What the last request left on the page: what may or may not have happened (alert) and what stands (status).
  let { alert = '', status = [] }: { alert?: string; status?: string[] } = $props()
</script>

{#if alert}
  <p class="mb-3 text-sm text-rust" role="alert">{alert}</p>
{/if}
{#if status.length > 0}
  <div class="mb-3 text-sm text-ink-muted" role="status">
    {#each status as line, i (i)}
      <p>{line}</p>
    {/each}
  </div>
{/if}
