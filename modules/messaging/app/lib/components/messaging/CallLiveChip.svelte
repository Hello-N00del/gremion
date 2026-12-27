<script lang="ts">
  import { t } from '$lib/i18n'
  import { onMount } from 'svelte'
  import { callStore, startRoomCall } from '$lib/stores/call-store.svelte'
  import { runningCalls, watchRunningCalls } from '$lib/stores/running-calls.svelte'

  onMount(() => watchRunningCalls())
  // A call of one of the person's rooms that they are not in. Further ones show in their rooms.
  const other = $derived(callStore.status === 'idle' ? runningCalls()[0] : undefined)
</script>

<!-- The live-call indicator of the TopBar's `liveCall` slot part (TASK-205b). Shown only while a call is
     running: the own one, or one in a room of the person, which the chip joins. TopBar keeps this part below
     768 px (its wrapper caps the width so a long label cannot push the bar wide). -->
{#if callStore.status !== 'idle'}
  <span class="call-live" title={$t('messaging.activeElementCallLivekit')}>
    <span class="pulse" aria-hidden="true"></span> {$t('messaging.callLive')}
  </span>
{:else if other}
  <button
    type="button"
    class="call-live"
    title={$t('messages.joinCallIn', { room: other.name })}
    aria-label={$t('messages.joinCallIn', { room: other.name })}
    onclick={() => startRoomCall(other.roomId, other.name)}
  >
    <span class="pulse" aria-hidden="true"></span>
    <span class="running">{$t('messages.callProgress')} ·</span>
    {$t('messages.joinCall')}
  </button>
{/if}

<style>
  .call-live {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 9px;
    border-radius: 100px;
    font-family: var(--font-mono);
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-weight: 500;
    background: var(--pine-soft);
    color: var(--pine);
    border: 1px solid transparent;
    white-space: nowrap;
    flex-shrink: 0;
  }
  button.call-live {
    cursor: pointer;
    min-height: 32px;
    border-color: var(--pine);
  }
  @media (max-width: 480px) {
    .running {
      display: none;
    }
  }
  .pulse {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--pine);
    box-shadow: 0 0 0 2px var(--pine-soft);
  }
</style>
