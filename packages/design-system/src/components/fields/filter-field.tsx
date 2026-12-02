import { Search } from 'lucide-react';

/**
 * A field that narrows a list to what matches the text typed in it, as it is typed. Its label
 * is its placeholder too, so it needs no room above it.
 */
export function FilterField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="rounded-field bg-fill text-label-tertiary has-focus-visible:focus-ring icon-sm flex h-7 items-center gap-1.5 px-2.5">
      <Search className="shrink-0" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        autoComplete="off"
        className="text-label placeholder:text-label-tertiary h-full min-w-0 flex-1 border-0 bg-transparent text-base focus-visible:outline-none"
      />
    </label>
  );
}
