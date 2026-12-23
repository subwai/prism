import { IconButton } from '@prism/design-system';
import { Menu } from 'lucide-react';

/**
 * Opens the app's menu, with File, Edit and the rest, below itself. It shows only on Windows:
 * macOS has the menu at the top of the screen, and Linux in a bar on the window's own frame.
 */
export function AppMenuButton() {
  if (globalThis.app.platform !== 'win32') {
    return null;
  }
  return (
    <IconButton
      label="Menu"
      showsTooltip={false}
      // Pressing it leaves focus where it was, as the menu's items, such as Paste and Rename…,
      // act on what has focus.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        globalThis.app.menu.popUp({ left, top: bottom }).catch(() => null);
      }}
    >
      <Menu />
    </IconButton>
  );
}
