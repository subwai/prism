import { Check, ChevronsUpDown } from 'lucide-react';

declare module 'react' {
  // oxlint-disable-next-line typescript/no-namespace -- Must match React's declaration to merge with it.
  namespace JSX {
    interface IntrinsicElements {
      /** Shows a copy of the chosen option inside a customizable select's button. */
      selectedcontent: DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

export interface SelectOption<Value extends string> {
  value: Value;
  label: string;
}

/**
 * Pop-up button with a menu drawn by the app rather than the OS, so it matches the theme. It is
 * a customizable `<select>`, so the browser still provides what a native one does: the keys,
 * typing to jump to an option, placing the menu, and what screen readers are told.
 */
export function Select<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  showLabel = false,
}: {
  label: string;
  /** Show the label before the button; toolbars usually rely on the value alone. */
  showLabel?: boolean;
  value: Value;
  options: SelectOption<Value>[];
  onChange: (value: Value) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5 text-sm whitespace-nowrap">
      {showLabel && (
        // Once the toolbar it sits in has room; see `Toolbar`.
        <span className="text-label-tertiary hidden @2xl:inline" aria-hidden>
          {label}
        </span>
      )}
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as Value)}
        // The menu is placed below the button by the browser, flipped if it does not fit. The
        // button shows the chosen option's label, without its check mark.
        className="appearance-base-select rounded-control text-label-secondary picker-icon:hidden hover:bg-fill hover:text-label open:bg-fill open:text-label picker:mt-1 picker:min-w-36 picker:rounded-menu picker:bg-menu/90 picker:p-1.5 picker:text-label picker:material border-0 bg-transparent py-1 pr-1 pl-2 text-base [&_selectedcontent_svg]:hidden"
      >
        <button type="button" className="flex items-center gap-1">
          <selectedcontent />
          <ChevronsUpDown size={12} className="text-label-tertiary" />
        </button>
        {options.map((option) => (
          <option
            key={option.value}
            value={option.value}
            // The menu has one highlighted option, as a native one does, which the keys and the
            // pointer move alike. The browser only moves focus with the keys, so the pointer
            // focuses the option under it; styling hover as well would light up two at once.
            onPointerMove={(event) => event.currentTarget.focus()}
            className="group rounded-control checked:text-label focus:bg-accent focus:text-on-accent checkmark:hidden flex items-center gap-1.5 py-1.5 pr-3 pl-2 focus:outline-none"
          >
            <Check size={13} className="invisible group-checked:visible" />
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
