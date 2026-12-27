/**
 * The buyer's receipt for one ticket payment, and the notice of one refund, from
 * apps/medusa/src/modules/resend/emails/receipt.tsx: the same layout. That one showed the whole party at the whole
 * price without looking at a payment; this shows what this buyer was charged, or got back, and nobody else's money.
 */
import { Column } from "@react-email/column"
import { Row } from "@react-email/row"
import { Section } from "@react-email/section"
import { Text } from "@react-email/text"
import { TransactionalEmailLayout } from "./transactional-email-layout"
import { layoutStyles } from "./transactional-email-layout-styles"

export type TicketPaymentEmailProps = {
  stripeMode?: "test" | "live"
  kind: "receipt" | "refund"
  to: string
  order: { reference: string; tickets: number }
  event: { type: string; date: string; time: string }
  /** What was charged, or what this refund gave back */
  amount: string
  /** The payment a refund belongs to */
  charged: string
  recorded: string
  brand: { name: string; email: string; phone: string }
  year: number
}

const line = (label: string, value: string, total = false) => (
  <Row style={total ? layoutStyles.totalRow : { marginBottom: "0.5rem" }}>
    <Column style={{ width: "70%" }}>
      <Text style={total ? layoutStyles.totalLabel : layoutStyles.lineItemDescription}>{label}</Text>
    </Column>
    <Column align="right" style={{ width: "30%" }}>
      <Text style={total ? layoutStyles.totalLabel : layoutStyles.lineItemDescription}>{value}</Text>
    </Column>
  </Row>
)

export function ticketPaymentEmail({ stripeMode, kind, to, order, event, amount, charged, recorded, brand, year }: TicketPaymentEmailProps) {
  const refund = kind === "refund"
  const notice = stripeMode === "live" ? "" : stripeMode === "test" ? "Stripe sandbox" : "Simulated"
  const tickets = `${order.tickets} ${order.tickets === 1 ? "ticket" : "tickets"}`
  return (
    <TransactionalEmailLayout
      preview={((notice ? notice + " " : "") + (refund ? `refund of ${amount}` : "receipt") + " for order " + order.reference)}
      brandName={brand.name}
      headerLabel={refund ? "REFUND" : "RECEIPT"}
      billToContent={
        <>
          <Text style={layoutStyles.billToLabel}>{refund ? "REFUNDED TO" : "PAID BY"}</Text>
          <Text style={layoutStyles.billToText}>{to}</Text>
        </>
      }
      metaContent={
        <>
          <Text style={layoutStyles.metaText}>Order {order.reference}</Text>
          <Text style={layoutStyles.metaText}>Recorded: {recorded}</Text>
          <Text style={{ ...layoutStyles.metaText, margin: 0 }}>Status: {refund ? "REFUNDED" : "PAID"}{notice ? " (" + notice.toUpperCase() + ")" : ""}</Text>
        </>
      }
      thankYouText={refund ? "This refund goes to the payment method used for the order." : "Thank you for your order."}
      customNotes={stripeMode === "live" ? undefined : stripeMode === "test" ? "This is a Stripe sandbox payment. No real money moved." : "This is a test. The payment was simulated, and no real money moved."}
      brandContact={brand}
      year={year}
    >
      <Section style={layoutStyles.lineItemsSection}>
        {line(event.type, tickets)}
        <Text style={layoutStyles.lineItemSubtext}>
          {event.date} at {event.time}
        </Text>
      </Section>
      <Section style={layoutStyles.totalsSection}>
        {refund ? line("Amount charged for this order", charged) : null}
        {line(refund ? "This refund" : "Total paid", amount, true)}
      </Section>
      <Section style={layoutStyles.lineItemsSection}>
        <Text style={layoutStyles.lineItemSubtext}>
          {refund
            ? "This notice is about this one refund. Any other refund of the order has its own notice."
            : `This receipt covers your ${tickets} only, not the rest of the booking.`}
        </Text>
      </Section>
    </TransactionalEmailLayout>
  )
}
