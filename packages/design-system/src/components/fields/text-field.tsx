import { type Ref, useId } from 'react';

/** A labelled single-line text input, styled like the search field, with an optional hint or error. */
export function TextField({
  label,
  name,
  type = 'text',
  defaultValue,
  value,
  onChange,
  placeholder,
  hint,
  required,
  disabled,
  autoFocus,
  error,
  ref,
}: {
  label: string;
  name?: string;
  type?: 'password' | 'text';
  defaultValue?: string;
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
  /** Takes focus when its dialog opens; see `Dialog`. */
  autoFocus?: boolean;
  error?: string | null;
  ref?: Ref<HTMLInputElement>;
}) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="text-label-secondary text-sm">
        {label}
      </label>
      <input
        id={inputId}
        ref={ref}
        type={type}
        name={name}
        defaultValue={defaultValue}
        value={value}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        data-autofocus={autoFocus || undefined}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className="rounded-field bg-fill text-label placeholder:text-label-tertiary aria-invalid:inset-ring-danger-border h-7 min-w-0 px-2.5 text-base aria-invalid:inset-ring"
      />
      {hint && !error && (
        <span id={hintId} className="text-label-tertiary text-xs">
          {hint}
        </span>
      )}
      {error && (
        <span id={errorId} role="alert" className="text-danger text-sm">
          {error}
        </span>
      )}
    </div>
  );
}
