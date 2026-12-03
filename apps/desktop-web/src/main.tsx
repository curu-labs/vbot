import './index.css';

async function bootstrapDesktopWebview(): Promise<void> {
  if (typeof window !== 'undefined') {
    await (window as Window & { __VCODER_DESKTOP_BOOTSTRAP__?: Promise<void> })
      .__VCODER_DESKTOP_BOOTSTRAP__;
  }
  if (
    typeof window !== 'undefined' &&
    Boolean((window as Window & { __VCODER_RUST_DESKTOP__?: unknown }).__VCODER_RUST_DESKTOP__)
  ) {
    const { installRustDesktopBridgeIfPresent } = await import('./rustDesktopBridge.ts');
    installRustDesktopBridgeIfPresent();
  } else {
    const { installGlobalCloudBotBridge } = await import('./cloudBotBridge.ts');
    installGlobalCloudBotBridge();
  }

  const { mountDesktopWebview } = await import('./mountDesktopWebview.tsx');
  mountDesktopWebview();
}

void bootstrapDesktopWebview();
