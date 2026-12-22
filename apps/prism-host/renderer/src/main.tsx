import '#style.css';
import { HostApp } from '#app';
import { setAccentColor } from '@prism/design-system';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

async function bootstrap(): Promise<void> {
  try {
    setAccentColor(await globalThis.hostApp.getAccentColor());
    globalThis.hostApp.onAccentColorChange(setAccentColor);
  } catch {
    // Keep default theme accent if accent query is unavailable.
  }

  const rootElement = document.querySelector('#root');
  if (!rootElement) {
    throw new Error('Missing #root element for Prism Host settings window.');
  }

  createRoot(rootElement).render(
    <StrictMode>
      <HostApp />
    </StrictMode>,
  );
}

bootstrap().catch(() => null);
