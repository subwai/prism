import { commandFor, frontLayer, isInLayer } from '#keyboard/keymap';
import { type Command, COMMANDS } from '@prism/keybindings';
import { type RefCallback, useEffect, useLayoutEffect, useRef } from 'react';

type Handlers = Partial<Record<Command, () => void>>;

/** A command on its way to whatever handles it, bubbling up from where it starts. */
class CommandEvent extends Event {
  constructor(readonly command: Command) {
    super('command', { bubbles: true, cancelable: true });
  }
}

/** Sends `command` from `target`; true if something handled it. */
function sendCommand(target: EventTarget, command: Command) {
  const event = new CommandEvent(command);
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

/**
 * Runs `command` as its key or menu item would, like a responder chain: first what has focus
 * and what holds it, up to the window; then, if none of those handles it, the fallbacks of the
 * frontmost layer, the open sheet or else the window, innermost first. So the viewer's keys
 * work with focus elsewhere in its sheet, and a covered viewer never receives them.
 */
export function runCommand(command: Command) {
  if (sendCommand(document.activeElement ?? document.body, command)) {
    return;
  }
  const layer = frontLayer();
  const fallbacks = [...layer.querySelectorAll('[data-command-fallback]')].filter((element) =>
    isInLayer(element, layer),
  );
  for (const fallback of fallbacks.toReversed()) {
    if (sendCommand(fallback, command)) {
      return;
    }
  }
}

/** Commands the menu carries out itself, in the main process, so their keys are left to it. */
const MENU_COMMANDS = new Set<Command>(['hardReload', 'pauseBackgroundWork']);

// Keys that something focused already handled are left alone, as are the menu's own commands.
function runCommandForKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) {
    return;
  }
  const command = commandFor(event);
  if (command && !MENU_COMMANDS.has(command)) {
    event.preventDefault();
    runCommand(command);
  }
}

/** Carries out commands from the menu and from keys, as the keymap resolves them. */
export function startCommands() {
  globalThis.addEventListener('keydown', runCommandForKey);
  const stopMenu = globalThis.app.onCommand((command) => {
    if (Object.hasOwn(COMMANDS, command)) {
      runCommand(command);
    }
  });
  return () => {
    globalThis.removeEventListener('keydown', runCommandForKey);
    stopMenu();
  };
}

/** Runs the handler `handlers` has for a command that reaches it, and stops it there. */
function runHandler(event: Event, handlers: Handlers) {
  const handler = event instanceof CommandEvent ? handlers[event.command] : undefined;
  if (handler) {
    event.preventDefault();
    event.stopPropagation();
    handler();
  }
}

/** The handlers of the latest render, for listeners that outlive it. */
function useLatestHandlers(handlers: Handlers) {
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
  });
  return latest;
}

/**
 * Handles `handlers`' commands while focus is inside the element the returned ref goes on.
 * As a `fallback`, it also handles those nothing focused does while it is in the frontmost
 * layer: how the viewer answers its keys with focus on the sheet's close button.
 */
export function useCommands(
  handlers: Handlers,
  { fallback = false } = {},
): RefCallback<HTMLElement> {
  const latest = useLatestHandlers(handlers);
  const listener = (event: Event) => runHandler(event, latest.current);
  return (element: HTMLElement) => {
    element.toggleAttribute('data-command-fallback', fallback);
    element.addEventListener('command', listener);
    return () => element.removeEventListener('command', listener);
  };
}

/** Handles `handlers`' commands wherever focus is, when nothing closer to it does. */
export function useGlobalCommands(handlers: Handlers) {
  const latest = useLatestHandlers(handlers);
  useEffect(() => {
    const listener = (event: Event) => runHandler(event, latest.current);
    document.addEventListener('command', listener);
    return () => document.removeEventListener('command', listener);
  }, [latest]);
}
