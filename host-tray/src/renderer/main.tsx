import '#renderer/style.css';
import { HostTrayApp } from '#renderer/app';
import { setAccentColor } from '@prism/design-system';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

async function bootstrap(): Promise<void> {
  try {
    setAccentColor(await globalThis.hostTray.getAccentColor());
    globalThis.hostTray.onAccentColorChange(setAccentColor);
  } catch {
    // Keep default theme accent if accent query is unavailable.
  }

  const rootElement = document.querySelector('#root');
  if (!rootElement) {
    throw new Error('Missing #root element for Prism Host tray UI.');
  }

  createRoot(rootElement).render(
    <StrictMode>
      <HostTrayApp />
    </StrictMode>,
  );
}

bootstrap().catch(() => null);
