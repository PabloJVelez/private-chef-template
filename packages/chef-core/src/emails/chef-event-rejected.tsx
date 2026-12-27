/**
 * The guest's rejection notice, from apps/medusa/src/modules/resend/emails/chef-event-rejected.tsx: the same layout
 * and words. The reason is the one the chef wrote for the guest. The chef's private notes, which the template printed
 * as a "Note from", are not a property of this email. The brand and contact are the store's own.
 */
import { Button } from "@react-email/button"
import { Column } from "@react-email/column"
import { Row } from "@react-email/row"
import { Section } from "@react-email/section"
import { Text } from "@react-email/text"
import { TransactionalEmailLayout } from "./transactional-email-layout"
import { layoutStyles } from "./transactional-email-layout-styles"

export type ChefEventRejectedEmailProps = {
  customer: {
    first_name: string
    last_name: string
    email: string
    phone: string
  }
  booking: {
    date: string
    time: string
    event_type: string
    location_type: string
    location_address: string
    party_size: number
  }
  rejection: {
    reason: string
  }
  requestReference: string
  rejectionDate: string
  brand: {
    name: string
    email: string
    phone: string
  }
  year: number
}

function row(label: string, value: string) {
  return (
    <Row style={{ marginBottom: "0.5rem" }}>
      <Column style={{ width: "38%" }}>
        <Text style={layoutStyles.lineItemDescription}>{label}</Text>
      </Column>
      <Column style={{ width: "62%" }}>
        <Text style={layoutStyles.lineItemSubtext}>{value}</Text>
      </Column>
    </Row>
  )
}

export function chefEventRejectedEmail({
  customer,
  booking,
  rejection,
  requestReference,
  rejectionDate,
  brand,
  year,
}: ChefEventRejectedEmailProps) {
  return (
    <TransactionalEmailLayout
      preview="Update regarding your chef event request"
      brandName={brand.name}
      headerLabel="REQUEST UPDATE"
      billToContent={
        <>
          <Text style={layoutStyles.billToLabel}>REQUESTED BY</Text>
          <Text style={layoutStyles.billToText}>
            {customer.first_name} {customer.last_name}
          </Text>
          <Text style={{ ...layoutStyles.metaText, margin: "0.25rem 0 0 0" }}>{customer.email}</Text>
          <Text style={{ ...layoutStyles.metaText, margin: "0.25rem 0 0 0" }}>{customer.phone}</Text>
        </>
      }
      metaContent={
        <>
          <Text style={layoutStyles.metaText}>Reference #{requestReference}</Text>
          <Text style={layoutStyles.metaText}>Updated: {rejectionDate}</Text>
          <Text style={{ ...layoutStyles.metaText, margin: 0 }}>Status: NOT AVAILABLE</Text>
        </>
      }
      thankYouText="We hope to work with you on a future event."
      brandContact={brand}
      year={year}
    >
      <Section style={layoutStyles.lineItemsSection}>
        <Text style={layoutStyles.lineItemDescription}>
          Thank you for your interest. We are unable to accommodate this request at this time.
        </Text>
      </Section>

      <Section style={layoutStyles.lineItemsSection}>
        <Text style={{ ...layoutStyles.lineItemDescription, fontWeight: 700, marginBottom: "0.75rem" }}>
          Request summary
        </Text>
        {row("Date & time", `${booking.date} at ${booking.time}`)}
        {row("Event type", booking.event_type)}
        {row("Party size", `${booking.party_size} guests`)}
        {row("Location", `${booking.location_type} — ${booking.location_address}`)}
      </Section>

      <Section style={layoutStyles.lineItemsSection}>
        <Text style={{ ...layoutStyles.lineItemDescription, fontWeight: 700, marginBottom: "0.5rem" }}>
          Reason
        </Text>
        <Text style={{ ...layoutStyles.lineItemSubtext, whiteSpace: "pre-line" }}>{rejection.reason}</Text>
      </Section>

      <Section style={layoutStyles.lineItemsSection}>
        <Text style={{ ...layoutStyles.lineItemDescription, fontWeight: 700, marginBottom: "0.5rem" }}>
          Other options
        </Text>
        <Text style={layoutStyles.lineItemSubtext}>
          • Try a different date or time
          <br />
          • Explore other event formats
          <br />
          • Contact us for a custom arrangement
        </Text>
      </Section>

      {brand.email ? (
        <Section style={{ ...layoutStyles.lineItemsSection, textAlign: "center" as const }}>
          <Button
            href={`mailto:${brand.email}`}
            style={{
              backgroundColor: "#1a1a1a",
              color: "#fff",
              padding: "12px 24px",
              borderRadius: "6px",
              fontWeight: 600,
            }}
          >
            Contact {brand.name}
          </Button>
        </Section>
      ) : null}
    </TransactionalEmailLayout>
  )
}
