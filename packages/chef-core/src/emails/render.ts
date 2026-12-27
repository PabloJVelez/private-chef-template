import { renderToStaticMarkup } from 'react-dom/server';
import { chefEventAcceptedEmail, type ChefEventAcceptedEmailProps } from './chef-event-accepted';
import { chefEventRejectedEmail, type ChefEventRejectedEmailProps } from './chef-event-rejected';
import { ticketPaymentEmail, type TicketPaymentEmailProps } from './ticket-payment';
import { chefEventRequestedEmail, type ChefEventRequestedEmailProps } from './chef-event-requested';

/** The template names this package renders, as the template's Resend provider lists them. */
const templates: Record<string, (props: any) => React.ReactElement> = {
  'chef-event-requested': (props: ChefEventRequestedEmailProps) => chefEventRequestedEmail(props),
  'chef-event-rejected': (props: ChefEventRejectedEmailProps) => chefEventRejectedEmail(props),
  'chef-event-accepted': (props: ChefEventAcceptedEmailProps) => chefEventAcceptedEmail(props),
  'ticket-payment': (props: TicketPaymentEmailProps) => ticketPaymentEmail(props),
};

/** The doctype `@react-email/render` writes. That package is not used: it bundles an HTML formatter the Worker would carry. */
const DOCTYPE =
  '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">';

export function renderEmail(template: string, props: unknown): string {
  const build = templates[template];
  if (!build) throw new Error(`No email template is named "${template}"`);
  return DOCTYPE + renderToStaticMarkup(build(props));
}
