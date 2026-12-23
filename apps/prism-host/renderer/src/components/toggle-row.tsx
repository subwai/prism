import { useId } from 'react';

/** One on/off setting: a checkbox with its name and what it does. */
export function ToggleRow({
  checked,
  description,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  description: string;
  disabled: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  const inputId = useId();
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={inputId} className="text-label block cursor-pointer text-sm font-medium">
          {label}
        </label>
        <span className="text-label-tertiary block text-xs">{description}</span>
      </div>
      <input
        id={inputId}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
        className="accent-accent size-4 cursor-pointer"
      />
    </div>
  );
}
