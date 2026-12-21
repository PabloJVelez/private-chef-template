/**
 * The guest's notice that the chef accepted their request, from apps/medusa/src/modules/resend/emails/chef-event-accepted.tsx:
 * the same layout. Pending a decision on the ticket product (BTS-34), it has no purchase link, deposit or deadline: it
 * says the chef will follow up about payment. The chef's notes, which the template printed, are private here.
 */
import { Button } from "@react-email/button"
import { Column } from "@react-email/column"
import { Row } from "@react-email/row"
import { Section } from "@react-email/section"
import { Text } from "@react-email/text"
import { TransactionalEmailLayout } from "./transactional-email-layout"
import { layoutStyles } from "./transactional-email-layout-styles"

export type ChefEventAcceptedEmailProps = {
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
    menu: string
  }
  event: { total_price: string }
  requestReference: string
  acceptanceDate: string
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

export function chefEventAcceptedEmail({
  customer,
  booking,
  event,
  requestReference,
  acceptanceDate,
  brand,
  year,
}: ChefEventAcceptedEmailProps) {
  return (
    <TransactionalEmailLayout
      preview="Your chef event is confirmed"
      brandName={brand.name}
      headerLabel="EVENT CONFIRMED"
      billToContent={
        <>
          <Text style={layoutStyles.billToLabel}>BOOKED FOR</Text>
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
          <Text style={layoutStyles.metaText}>Accepted: {acceptanceDate}</Text>
          <Text style={{ ...layoutStyles.metaText, margin: 0 }}>Status: CONFIRMED</Text>
        </>
      }
      thankYouText="We look forward to hosting your event."
      brandContact={brand}
      year={year}
    >
      <Section style={layoutStyles.lineItemsSection}>
        <Text style={layoutStyles.lineItemDescription}>
          Great news: your request is accepted and this date and time are reserved for your event.
        </Text>
      </Section>

      <Section style={layoutStyles.lineItemsSection}>
        <Text style={{ ...layoutStyles.lineItemDescription, fontWeight: 700, marginBottom: "0.75rem" }}>
          Event details
        </Text>
        {row("Date & time", `${booking.date} at ${booking.time}`)}
        {row("Event type", booking.event_type)}
        {row("Menu", booking.menu)}
        {row("Party size", `${booking.party_size} guests`)}
        {row("Location", `${booking.location_type} — ${booking.location_address}`)}
        {row("Total", event.total_price)}
      </Section>

      <Section style={layoutStyles.lineItemsSection}>
        <Text style={{ ...layoutStyles.lineItemDescription, fontWeight: 700, marginBottom: "0.5rem" }}>
          Next steps
        </Text>
        <Text style={layoutStyles.lineItemSubtext}>
          {brand.name || "The chef"} will contact you about payment. Reply to this email with any questions.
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
