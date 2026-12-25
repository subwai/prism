import type { ReactNode } from 'react';

/** Why something failed, in a red box beside what failed, announced to screen readers. */
export function ErrorNotice({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="bg-danger-fill border-danger-border text-danger rounded-field border px-3 py-2 text-sm"
    >
      {children}
    </p>
  );
}
