import { tv } from '#cn';
import { PopupLayer } from '#components/window/popup-layer';
import { type ReactNode, type Ref, useCallback, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { VariantProps } from 'tailwind-variants';

const dialog = tv({
  base: 'no-drag m-auto flex-col overflow-hidden p-0 text-inherit shadow-window backdrop:bg-scrim backdrop:backdrop-blur-sm open:flex',
  defaultVariants: { size: 'large', surface: 'solid' },
  variants: {
    // Floating sizes are framed; `full` covers the whole window edge to edge.
    size: {
      full: 'size-full max-h-none max-w-none',
      large: 'sheet-large rounded-window border border-edge',
      medium: 'sheet-medium rounded-window border border-edge',
      /** As tall as its contents, for a short form or question, with room around them. */
      small: 'w-90 gap-4 rounded-window border border-edge p-4',
    },
    surface: {
      /** Frosted glass: the blurred window shows through, as for a quick preview. */
      material: 'bg-surface/65 backdrop-blur-2xl backdrop-saturate-150',
      solid: 'bg-surface',
    },
  },
});

/**
 * Opens a dialog as it mounts. A ref callback, not an effect: its cleanup closes the dialog
 * before React removes it, so the browser can return focus. React's `autoFocus` runs before the
 * dialog opens, when nothing inside can take focus, hence the data attribute.
 */
function openModal(element: HTMLDialogElement) {
  element.showModal();
  element.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  return () => element.close();
}

/** Attaches a forwarded ref to `value`, returning its cleanup. */
function attachRef<Value>(ref: NonNullable<Ref<Value>>, value: Value): () => void {
  if (typeof ref === 'function') {
    const cleanup = ref(value);
    return () => {
      if (typeof cleanup === 'function') {
        cleanup();
      } else {
        ref(null);
      }
    };
  }
  ref.current = value;
  return () => {
    ref.current = null;
  };
}

/**
 * Modal sheet over a blurred window. Escape calls `onClose` instead of closing directly.
 * Focus starts on the element marked `data-autofocus`, if any, and returns where it was.
 * It is named by the ID of its visible title, `labelledBy`, or by `label` if it has none.
 * A `small` one lays its children out in a padded column: a `DialogTitle`, the content, and a
 * `DialogFooter`; a form around them can pass its children through with `className="contents"`.
 */
export function Dialog({
  ref,
  children,
  label,
  labelledBy,
  describedBy,
  onClose,
  size,
  surface,
}: ({ label: string; labelledBy?: never } | { label?: never; labelledBy: string }) & {
  ref?: Ref<HTMLDialogElement>;
  children: ReactNode;
  /** The ID of a line that says more about it, such as what kind of preview it is. */
  describedBy?: string;
  onClose: () => void;
} & VariantProps<typeof dialog>) {
  // Pop-ups inside open in the dialog, as the page outside it is inert.
  const layer = useRef<HTMLDialogElement>(null);
  // Kept stable across renders so re-rendering or changing `ref` never closes and reopens the
  // dialog.
  const attach = useCallback((element: HTMLDialogElement) => {
    layer.current = element;
    const close = openModal(element);
    return () => {
      layer.current = null;
      close();
    };
  }, []);
  useLayoutEffect(() => (layer.current && ref ? attachRef(ref, layer.current) : undefined), [ref]);
  return createPortal(
    <dialog
      ref={attach}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className={dialog({ size, surface })}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <PopupLayer value={layer}>{children}</PopupLayer>
    </dialog>,
    document.body,
  );
}

/** A small dialog's heading; give its `id` to the dialog's `labelledBy`. */
export function DialogTitle({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="text-md truncate font-semibold">
      {children}
    </h2>
  );
}

/** A small dialog's buttons, at its foot and to the right, the main one last. */
export function DialogFooter({ children }: { children: ReactNode }) {
  return <div className="flex justify-end gap-2">{children}</div>;
}
