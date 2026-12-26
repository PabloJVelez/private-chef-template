import type { PropsWithChildren } from 'react';

/** Shared presentation only: the cart and the unlisted seat checkout have different pricing rules. */
export function TicketSummary({ children, label = 'Ticket summary' }: PropsWithChildren<{ label?: string }>) {
  return (
    <section
      aria-label={label}
      className="space-y-3 rounded-lg border border-accent-200 bg-accent-50 p-4 text-white tabular-nums sm:p-5"
    >
      {children}
    </section>
  );
}

export const ticketActionClass = 'w-full !rounded-lg bg-primary-800 font-semibold shadow-sm hover:bg-primary-900';
