import { app } from '../../scripts/app.js';
app.registerExtension({
  name: 'dsh.ComfyUI.LiveBridge',
  async setup() {
    async function connect() {
      if (window.__DSH_COMFYUI_BRIDGE_ACTIVE__) return;
      const params = new URLSearchParams(location.search);
      const configured = params.get('dsh_bridge');
      const bridgeBase = configured || (typeof __DSH_DEFAULT_BRIDGE__ === 'string' ? __DSH_DEFAULT_BRIDGE__ : null);
      // The pane identity the dsh panel puts in the frame URL. The host only mints a bridge
      // credential for a pane a panel opened, so a standalone ComfyUI page (installed default
      // without a panel) has nothing to handshake with and stays quiet instead of retrying.
      const clientId = params.get('dsh_client'), sessionId = params.get('dsh_session');
      if (!bridgeBase || !clientId || !sessionId) return;
      try {
        const response = await fetch(bridgeBase + '/__dsh_comfyui/bootstrap?' + new URLSearchParams({ clientId, sessionId }));
        if (!response.ok) throw new Error('Bridge unavailable');
        window.__DSH_COMFYUI_BOOTSTRAP__ = await response.json();
        const script = document.createElement('script');
        script.src = bridgeBase + '/__dsh_comfyui/bridge.js';
        script.onerror = () => setTimeout(connect, 3000);
        document.head.appendChild(script);
      } catch { setTimeout(connect, 3000); }
    }
    connect();
  }
});
