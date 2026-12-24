/** A choice about the folder that is picked, such as whether it is already in use. */
export interface PickerChoice {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}

export function PickerCheckbox({ choice, disabled }: { choice: PickerChoice; disabled: boolean }) {
  return (
    <label className="text-label flex items-center gap-1.5 text-sm">
      <input
        type="checkbox"
        checked={choice.checked}
        disabled={disabled}
        onChange={(event) => {
          choice.onChange(event.target.checked);
        }}
        className="accent-accent"
      />
      {choice.label}
    </label>
  );
}
