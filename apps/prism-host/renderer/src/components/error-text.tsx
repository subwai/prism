/** Why something failed, announced to screen readers. */
export function ErrorText({ children }: { children: string }) {
  return (
    <p role="alert" className="rounded-field bg-danger-fill text-danger px-2.5 py-1.5 text-sm">
      {children}
    </p>
  );
}
