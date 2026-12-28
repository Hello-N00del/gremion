<!-- gremion-ui/src/lib/components/VideoCallPip.svelte -->
<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import { untrack } from 'svelte'
  import { callStore, endCall, setFullscreen, setExpanded } from '$lib/stores/call-store.svelte'
  import { draggable } from '$lib/actions/draggable'
  import { env } from '$env/dynamic/public'
  import { isShowableName } from './messaging/sender-label'
  import { pageOrigin as readPageOrigin } from './page-origin'
  import { createCallHost, type CallBatch, type MatrixCredentials } from './call-host'
  import { joinChatStream } from '$lib/stores/chat-stream'
  import type { SessionUser } from '$lib/auth/types'

  let { user }: { user: SessionUser | undefined } = $props()

  let dmRoomAlias = $state<string | null>(null)
  let error = $state<string | null>(null)
  // Separate loading flags so group + DM loading states don't race each other
  let matrixCredsLoading = $state(false)
  let dmAliasLoading = $state(false)
  let loading = $derived(matrixCredsLoading || dmAliasLoading)

  // Matrix credentials for element-call widget mode auth.
  // Fetched once per call; provides userId, homeserver URL, and OpenID token.
  let matrixCreds = $state<MatrixCredentials | null>(null)

  // Ref to whichever iframe is currently mounted (PiP or fullscreen).
  let iframeRef = $state<HTMLIFrameElement | null>(null)

  // One gremion-ui serves every customer host, so the process env (PUBLIC_*) names ONE of them. In the
  // browser the frame is therefore derived from the page the user is on: the Element Call proxy lives under
  // /element-call on every host, and a frame on any other origin is blocked by `frame-src 'self'`. The env
  // values are only the server-render fallback (this component renders no frame until a call is started,
  // which is client-side only).
  const pageOrigin = readPageOrigin()
  const elementCallBase = pageOrigin ? `${pageOrigin}/element-call` : (env.PUBLIC_ELEMENT_CALL_URL ?? 'http://localhost:8085')
  // Scheme+host+port only — used for postMessage targetOrigin and event.origin checks.
  // When element-call is proxied under /element-call/, the origin is the same as the
  // host page (localhost:3001) even though elementCallBase has a path component.
  const elementCallOrigin = (() => { try { return new URL(elementCallBase).origin } catch { return elementCallBase } })()
  const parentUrl = pageOrigin ?? env.PUBLIC_BASE_URL ?? 'http://localhost:3001'
  const WIDGET_ID = 'element-call-pip'

  // Tracks the open Document Picture-in-Picture window (Chrome 116+).
  // When non-null the main container is hidden but the iframe stays alive,
  // keeping all WebRTC connections and media streams intact.
  let pipWindow = $state<Window | null>(null)
  const supportsDocPip = $derived(typeof window !== 'undefined' && 'documentPictureInPicture' in window)

  async function openDocumentPip(): Promise<void> {
    const dpip = (
      window as {
        documentPictureInPicture?: { requestWindow(o: { width: number; height: number }): Promise<Window> }
      }
    ).documentPictureInPicture
    if (!dpip) return

    // Collect live video streams from the same-origin iframe before opening the
    // window so we can size it correctly.  Falls back gracefully if cross-origin
    // (e.g. proxy not configured) or if streams haven't started yet.
    let sourceVideos: HTMLVideoElement[] = []
    try {
      const iframeDoc = iframeRef?.contentDocument
      if (iframeDoc) {
        sourceVideos = (Array.from(iframeDoc.querySelectorAll('video')) as HTMLVideoElement[]).filter(
          (v) => v.srcObject instanceof MediaStream && (v.srcObject as MediaStream).active,
        )
      }
    } catch { /* cross-origin iframe — no video capture */ }

    const hasVideo = sourceVideos.length > 0

    let pw: Window
    try {
      pw = await dpip.requestWindow({
        width: hasVideo ? 400 : 320,
        height: hasVideo ? 300 : 140,
      })
    } catch {
      return
    }

    // Copy stylesheets so CSS variables (dark-mode tokens, etc.) work in the PiP window
    Array.from(document.styleSheets).forEach((sheet) => {
      try {
        if (sheet.href) {
          const link = pw.document.createElement('link')
          link.rel = 'stylesheet'
          link.href = sheet.href
          pw.document.head.appendChild(link)
        } else {
          const style = pw.document.createElement('style')
          style.textContent = Array.from(sheet.cssRules).map((r) => r.cssText).join('\n')
          pw.document.head.appendChild(style)
        }
      } catch { /* cross-origin stylesheet — skip */ }
    })

    const animStyle = pw.document.createElement('style')
    animStyle.textContent = '@keyframes pip-pulse{0%,100%{opacity:1}50%{opacity:.4}}'
    pw.document.head.appendChild(animStyle)

    const body = pw.document.body
    body.style.cssText =
      'margin:0;padding:0;background:#09090b;color:#fafafa;font-family:system-ui,sans-serif;height:100%;display:flex;flex-direction:column;user-select:none;overflow:hidden;'

    const header = pw.document.createElement('div')
    header.style.cssText =
      'display:flex;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid #27272a;min-width:0;flex-shrink:0;'
    const dot = pw.document.createElement('span')
    dot.style.cssText =
      'display:inline-block;width:8px;height:8px;border-radius:50%;background:#22c55e;flex-shrink:0;animation:pip-pulse 2s ease-in-out infinite;'
    const nameEl = pw.document.createElement('span')
    nameEl.style.cssText =
      'font-size:13px;font-weight:500;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
    nameEl.textContent = callStore.roomDisplayName
    header.appendChild(dot)
    header.appendChild(nameEl)
    body.appendChild(header)

    // Live video grid — only shown when same-origin iframe streams are available.
    // Audio stays muted here; the main window's iframe is already playing audio.
    if (hasVideo) {
      const cols = sourceVideos.length === 1 ? 1 : 2
      const videoGrid = pw.document.createElement('div')
      videoGrid.style.cssText =
        `flex:1;display:grid;grid-template-columns:repeat(${cols},1fr);gap:1px;background:#000;overflow:hidden;`
      for (const src of sourceVideos) {
        const vid = pw.document.createElement('video')
        vid.srcObject = src.srcObject
        vid.autoplay = true
        vid.muted = true
        vid.playsInline = true
        vid.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000;display:block;'
        videoGrid.appendChild(vid)
        vid.play().catch(() => {})
      }
      body.appendChild(videoGrid)
    }

    const controls = pw.document.createElement('div')
    controls.style.cssText = hasVideo
      ? 'display:flex;gap:10px;padding:8px 14px;align-items:center;justify-content:center;flex-shrink:0;border-top:1px solid #27272a;'
      : 'display:flex;gap:10px;padding:14px;flex:1;align-items:center;justify-content:center;'

    function makeBtn(text: string, bg: string, hoverBg: string, border: string): HTMLButtonElement {
      const btn = pw.document.createElement('button')
      btn.textContent = text
      btn.style.cssText = `padding:7px 14px;border-radius:6px;border:${border};background:${bg};color:#fafafa;font-size:12px;cursor:pointer;white-space:nowrap;`
      btn.addEventListener('mouseenter', () => { btn.style.background = hoverBg })
      btn.addEventListener('mouseleave', () => { btn.style.background = bg })
      return btn
    }

    const expandBtn = makeBtn($t('common.open'), '#18181b', '#27272a', '1px solid #3f3f46')
    expandBtn.addEventListener('click', () => {
      setFullscreen(true)
      window.focus()
      pw.close()
    })

    const endBtn = makeBtn('✕ ' + $t('messaging.endCallShort'), '#ef4444', '#dc2626', 'none')
    endBtn.addEventListener('click', () => {
      endCall()
      pw.close()
    })

    controls.appendChild(expandBtn)
    controls.appendChild(endBtn)
    body.appendChild(controls)

    pipWindow = pw
    pw.addEventListener('pagehide', () => { pipWindow = null })
  }

  let iframeUrl = $derived.by(() => {
    if (!callStore.matrixRoomId || callStore.status === 'idle' || !matrixCreds) return null

    const { userId, matrixBaseUrl } = matrixCreds
    // a session name that is an address is no name to show in a call
    const displayName = isShowableName(user?.name) ? user.name : $t('status.unknown')
    const params = new URLSearchParams({
      skipLobby: 'true',
      lang: $lang,
      displayName,
      // Widget API params — enable widget mode so element-call skips the login
      // screen and instead uses postMessage to get OpenID credentials from us.
      widgetId: WIDGET_ID,
      parentUrl,
      userId,
      baseUrl: matrixBaseUrl,
      // element-call's aGe() initializer requires roomId + deviceId as query params
      // in widget mode or it throws and falls back to standalone/guest mode.
      // deviceId is a stable pseudonym; actual Matrix API calls use the server-side
      // user token, so Synapse doesn't need this device to exist.
      deviceId: 'ECPIP',
    })

    if (callStore.matrixRoomId.startsWith('!')) {
      // Group call: room ID in both path (for React Router) and query param (for widget API init)
      const roomId = callStore.matrixRoomId
      params.set('roomId', roomId)
      return `${elementCallBase}/room/${encodeURIComponent(roomId)}?${params}`
    }

    // DM call: use the derived alias resolved from the API.
    // roomId not set for DM because we don't have a Matrix room ID — widget mode
    // aGe() will throw and fall back gracefully; LiveKit media still works.
    if (dmRoomAlias) {
      return `${elementCallBase}/room/${encodeURIComponent(dmRoomAlias)}?${params}`
    }

    return null
  })

  // Fetch Matrix credentials (userId + OpenID token) when a call starts.
  // Runs once per call; clears when the call ends.
  $effect(() => {
    if (callStore.status === 'idle') {
      matrixCreds = null
      return
    }

    // Don't re-fetch if already resolved — untrack prevents a reactive loop
    if (untrack(() => matrixCreds !== null)) return

    let cancelled = false
    matrixCredsLoading = true

    fetch('/api/video/openid-token')
      .then((r) => r.json())
      .then((data: MatrixCredentials | { error?: string }) => {
        if (cancelled) return
        if ('userId' in data) {
          matrixCreds = data as MatrixCredentials
        } else {
          error = (data as { error?: string }).error ?? $t('common.matrixAuthenticationFailed')
        }
      })
      .catch(() => {
        if (!cancelled) error = $t('common.matrixConnectionFailed')
      })
      .finally(() => {
        if (!cancelled) matrixCredsLoading = false
      })

    return () => {
      cancelled = true
    }
  })

  // For DM calls, resolve a deterministic Matrix room alias via the API.
  $effect(() => {
    const mid = callStore.matrixRoomId
    if (callStore.status === 'idle' || !mid || mid.startsWith('!')) {
      dmRoomAlias = null
      dmAliasLoading = false
      error = null
      return
    }

    // DM call: matrixRoomId is the peer's Matrix user ID (@peer:server)
    dmRoomAlias = null
    error = null
    dmAliasLoading = true

    const serverName = mid.includes(':') ? mid.split(':').slice(1).join(':') : 'localhost'

    fetch('/api/video/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomType: 'dm', peerMatrixId: mid }),
    })
      .then((res) => res.json())
      .then((data: { success: boolean; roomName?: string; error?: string }) => {
        if (data.success && data.roomName) {
          dmRoomAlias = `#${data.roomName}:${serverName}`
        } else {
          error = data.error ?? $t('messaging.roomError')
        }
      })
      .catch(() => {
        error = $t('messaging.connectionError')
      })
      .finally(() => {
        dmAliasLoading = false
      })
  })

  // Widget API bridge — handles fromWidget postMessages sent by element-call.
  // element-call enters widget mode because widgetId + parentUrl are in the iframe URL.
  // What each message asks for is answered in call-host.ts.
  const host = createCallHost({
    widgetId: WIDGET_ID,
    roomId: () => callStore.matrixRoomId,
    credentials: () => matrixCreds,
    setCredentials: (c) => (matrixCreds = c),
    hangUp: endCall,
    fetch: (input, init) => fetch(input, init),
  })

  // While the call runs, the chat stream says what the others in the room do; the host hands it to the window.
  const inRoomCall = $derived(callStore.status !== 'idle' && callStore.matrixRoomId.startsWith('!'))
  $effect(() => {
    if (!inRoomCall) return
    const leave = joinChatStream({
      message: (data, first) => {
        let batch: CallBatch
        try {
          batch = JSON.parse(data) as CallBatch
        } catch {
          console.error('[call] a batch of the chat stream was not read')
          return
        }
        void host.takeBatch(batch, first)
      },
    })
    return () => {
      leave()
      host.end()
    }
  })

  function handleWidgetMessage(event: MessageEvent): void {
    // Validate origin — only accept messages from our element-call instance
    if (event.origin !== elementCallOrigin) return

    const msg = event.data as { api?: string; widgetId?: string; response?: unknown }
    // its own requests, and its replies to the host's (a reply keeps `toWidget` and adds a `response`)
    const fromWindow = msg.api === 'fromWidget' || (msg.api === 'toWidget' && msg.response !== undefined)
    if (!fromWindow || msg.widgetId !== WIDGET_ID) return

    // event.source is the iframe's contentWindow — always valid when a message
    // arrives from the frame, regardless of whether iframeRef has been set yet.
    const source = event.source as Window | null
    if (!source) return

    // Prefer iframeRef for async answers (e.g. after a fetch) in case the
    // iframe was remounted (PiP ↔ fullscreen toggle); fall back to source.
    host.handle(event.data, (message) => (iframeRef?.contentWindow ?? source).postMessage(message, elementCallOrigin))
  }

  function handleKeydown(e: KeyboardEvent) {
    // Esc steps the chrome down one level: fullscreen/expanded → floating PiP.
    if (e.key === 'Escape' && (callStore.status === 'fullscreen' || callStore.status === 'expanded')) {
      setExpanded(false)
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} onmessage={handleWidgetMessage} />

{#if callStore.status !== 'idle'}
  <!--
    Single persistent container: class/style updates reactively on mode switch.
    The <iframe> is a sibling to the header {#if} block — Svelte reuses its DOM
    node across fullscreen ↔ PiP transitions, keeping media streams alive.
  -->
  <div
    use:draggable={{
      position: callStore.pipPosition,
      onMove: (pos) => { callStore.pipPosition = pos },
      enabled: callStore.status === 'active' && !pipWindow,
    }}
    style="{pipWindow ? 'visibility:hidden;pointer-events:none;' : ''}{callStore.status === 'active' ? `right:${callStore.pipPosition.x}px;bottom:${callStore.pipPosition.y}px;` : ''}"
    class="call-chrome call-{callStore.status}"
    role="dialog"
    aria-label={callStore.status === 'fullscreen'
      ? $t('messaging.videoCallFullscreen')
      : callStore.status === 'expanded'
        ? $t('messaging.videoCallSidebar')
        : $t('common.videoCall')}
  >
    <!-- App-owned chrome (v5 tokens). The Element Call in-iframe controls
         are NOT re-skinned — only this outer frame/header/bar. -->
    {#if callStore.status === 'fullscreen'}
      <div class="call-head call-head-lg">
        <div class="call-head-title">
          <span class="call-live-dot"></span>
          <div>
            <div class="call-name">{callStore.roomDisplayName}</div>
            <div class="call-sub mono">{$t('common.livekitBridgeElementCall')}</div>
          </div>
        </div>
        <div class="call-head-actions">
          <button class="call-btn" onclick={() => setExpanded(true)} title={$t('nav.sidebar')} aria-label={$t('common.dockSidebar')}>{$t('nav.sidebar')}</button>
          <button class="call-btn" onclick={() => { setFullscreen(false); openDocumentPip() }} aria-label={$t('common.openAsFloatingWindow')}>{$t('common.pip')}</button>
          <button class="call-btn call-btn-danger" onclick={endCall}>{$t('common.endCall')}</button>
        </div>
      </div>
    {:else if callStore.status === 'expanded'}
      <div class="call-head call-head-md">
        <div class="call-head-title">
          <span class="call-live-dot"></span>
          <div>
            <div class="call-name">{callStore.roomDisplayName}</div>
            <div class="call-sub mono">{$t('common.livekitElementCall')}</div>
          </div>
        </div>
        <div class="call-head-actions">
          <button class="call-icon-btn" onclick={() => setExpanded(false)} title={$t('common.minimise')} aria-label={$t('common.minimise')}>⊟</button>
          <button class="call-icon-btn" onclick={() => setFullscreen(true)} title={$t('common.fullScreen')} aria-label={$t('common.fullScreen')}>⤢</button>
          <button class="call-icon-btn call-icon-danger" onclick={endCall} title={$t('common.endCall')} aria-label={$t('common.endCall')}>✕</button>
        </div>
      </div>
    {:else}
      <div class="call-head call-head-sm call-head-grab">
        <div class="call-head-title">
          <span class="call-live-dot"></span>
          <span class="call-name call-name-sm">{callStore.roomDisplayName}</span>
        </div>
        <div class="call-head-actions">
          {#if supportsDocPip}
            <button class="call-icon-btn" onclick={() => openDocumentPip()} title={$t('common.floatingWindow')} aria-label={$t('common.floatingWindow')}>⊞</button>
          {/if}
          <button class="call-icon-btn" onclick={() => setExpanded(true)} title={$t('nav.sidebar')} aria-label={$t('common.dockSidebar')}>⇥</button>
          <button class="call-icon-btn" onclick={() => setFullscreen(true)} title={$t('common.fullScreen')} aria-label={$t('common.fullScreen')}>⤢</button>
          <button class="call-icon-btn call-icon-danger" onclick={endCall} title={$t('common.endCall')} aria-label={$t('common.endCall')}>✕</button>
        </div>
      </div>
    {/if}

    {#if iframeUrl}
      <iframe
        bind:this={iframeRef}
        src={iframeUrl}
        title={$t('common.videoCall')}
        class="call-iframe"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
        allow="camera; microphone; display-capture; fullscreen; screen-wake-lock; picture-in-picture"
      ></iframe>
    {:else if loading}
      <div class="call-placeholder">{$t('common.connecting')}</div>
    {:else if error}
      <div class="call-placeholder call-error">
        <span>{error}</span>
        <button onclick={endCall} class="call-error-close">{$t('palette.hint.close')}</button>
      </div>
    {/if}
  </div>
{/if}

<style>
  /* v5 Task 4.6 — app-owned call chrome on the institutional token system.
     Three outer layouts: floating PiP (active), docked side-panel (expanded),
     full-bleed (fullscreen). The Element Call iframe controls are untouched. */
  .call-chrome {
    position: fixed;
    z-index: 9999;
    background: var(--surface);
    color: var(--ink);
    overflow: hidden;
    user-select: none;
    display: flex;
    flex-direction: column;
  }
  /* active — floating PiP corner card */
  .call-active {
    width: 320px;
    /* Right and bottom are added to the dragged position: the card stays above the home indicator and beside
       the notch. Top and left do not move it; the drag limits count all four (lib/actions/draggable.ts). */
    margin: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
    border: 1px solid var(--border);
    border-radius: var(--r-md, 12px);
    box-shadow: var(--shadow-3, 0 10px 30px rgba(0, 0, 0, 0.25));
  }
  /* expanded — docked side-panel on the right edge */
  .call-expanded {
    top: 0;
    right: 0;
    bottom: 0;
    width: 380px;
    max-width: 90vw;
    /* Docked to the screen edges, outside the app shell: keep the header buttons and the call frame clear. */
    padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) 0;
    border-left: 1px solid var(--border);
    box-shadow: var(--shadow-3, -8px 0 30px rgba(0, 0, 0, 0.2));
  }
  /* fullscreen — full-bleed */
  .call-fullscreen {
    inset: 0;
    z-index: 9998;
    width: 100%;
    padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
    background: var(--surface-2);
  }

  .call-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
    flex-shrink: 0;
  }
  .call-head-sm { padding: 8px 12px; }
  .call-head-md { padding: 12px 16px; }
  .call-head-lg { padding: 12px 18px; }
  .call-head-grab { cursor: grab; }
  .call-head-grab:active { cursor: grabbing; }

  .call-head-title { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .call-live-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--pine);
    flex-shrink: 0;
    animation: call-pulse 2s ease-in-out infinite;
  }
  @keyframes call-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
  .call-name {
    font-size: 14px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .call-name-sm { font-size: 12.5px; }
  .call-sub { font-size: 10.5px; color: var(--ink-muted); margin-top: 2px; }

  .call-head-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }

  .call-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 26px;
    height: 26px;
    padding: 0 6px;
    border: 1px solid transparent;
    border-radius: var(--r-sm, 6px);
    background: transparent;
    color: var(--ink-2);
    font-size: 13px;
    line-height: 1;
    cursor: pointer;
    transition: background var(--d-fast, 0.12s), color var(--d-fast, 0.12s);
  }
  .call-icon-btn:hover { background: var(--surface-3); color: var(--ink); }
  .call-icon-danger:hover { background: var(--rust); color: #fff; }

  .call-btn {
    padding: 6px 12px;
    border: 1px solid var(--border-strong, var(--border));
    border-radius: var(--r-sm, 6px);
    background: var(--surface);
    color: var(--ink);
    font-size: 12px;
    cursor: pointer;
    transition: background var(--d-fast, 0.12s);
  }
  .call-btn:hover { background: var(--surface-3); }
  .call-btn-danger {
    background: var(--rust);
    color: #fff;
    border-color: transparent;
  }
  .call-btn-danger:hover { opacity: 0.9; background: var(--rust); }

  .call-iframe {
    width: 100%;
    border: 0;
    display: block;
  }
  .call-active .call-iframe { height: 256px; }
  /* A short window (a phone held sideways): the frame gives way so that the whole card fits. The 64px are the
     title bar, the card border and the 8px the card keeps to the top and bottom edge. */
  .call-active .call-iframe,
  .call-active .call-placeholder {
    max-height: calc(100dvh - 64px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  }
  .call-expanded .call-iframe { flex: 1; }
  .call-fullscreen .call-iframe { flex: 1; }

  .call-placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 16px;
    font-size: 13px;
    color: var(--ink-muted);
    text-align: center;
  }
  .call-active .call-placeholder { height: 256px; }
  .call-expanded .call-placeholder,
  .call-fullscreen .call-placeholder { flex: 1; }
  .call-error { color: var(--rust); }
  .call-error-close {
    font-size: 12px;
    text-decoration: underline;
    background: none;
    border: none;
    color: var(--rust);
    cursor: pointer;
  }
</style>
