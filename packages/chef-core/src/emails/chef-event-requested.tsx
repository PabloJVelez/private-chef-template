/**
 * The email for a new request, from apps/medusa/src/modules/resend/emails/chef-event-requested.tsx: the guest's
 * acknowledgment and the chef's alert. Same layout. The brand, contact and links are the store's own, and the words
 * promise nothing: a request is not a booking, holds no time and takes no payment.
 */
import { Button } from "@react-email/button"
import { Column } from "@react-email/column"
import { Row } from "@react-email/row"
import { Section } from "@react-email/section"
import { Text } from "@react-email/text"
import { TransactionalEmailLayout } from "./transactional-email-layout"
import { layoutStyles } from "./transactional-email-layout-styles"

export type ChefEventRequestedEmailProps = {
  customer: {
    first_name: string
    last_name: string
    email: string
    phone: string
  }
  booking: {
    date: string
    time: string
    menu: string
    event_type: string
    location_type: string
    location_address: string
    party_size: number
    notes: string
    special_requirements: string
  }
  event: {
    total_price: string
  }
  requestReference: string
  /** This request in the chef's Admin (chef's alert only). */
  adminUrl?: string
  brand: {
    name: string
    email: string
    phone: string
    /** The chef's own words, e.g. "two days". */
    response_time: string
  }
  year: number
  emailType: "customer_confirmation" | "chef_notification"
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

function ChefEventRequestedEmailComponent({
  customer,
  booking,
  event,
  requestReference,
  adminUrl,
  brand,
  year,
  emailType,
}: ChefEventRequestedEmailProps) {
  const isCustomerEmail = emailType === "customer_confirmation"
  const billToContent = isCustomerEmail ? (
    <>
      <Text style={layoutStyles.billToLabel}>REQUESTED BY</Text>
      <Text style={layoutStyles.billToText}>
        {customer.first_name} {customer.last_name}
      </Text>
      <Text style={{ ...layoutStyles.metaText, margin: "0.25rem 0 0 0" }}>{customer.email}</Text>
      <Text style={{ ...layoutStyles.metaText, margin: "0.25rem 0 0 0" }}>{customer.phone}</Text>
    </>
  ) : (
    <>
      <Text style={layoutStyles.billToLabel}>CUSTOMER</Text>
      <Text style={layoutStyles.billToText}>
        {customer.first_name} {customer.last_name}
      </Text>
      <Text style={{ ...layoutStyles.metaText, margin: "0.25rem 0 0 0" }}>{customer.email}</Text>
      <Text style={{ ...layoutStyles.metaText, margin: "0.25rem 0 0 0" }}>{customer.phone}</Text>
    </>
  )

  const metaContent = (
    <>
      <Text style={layoutStyles.metaText}>Reference #{requestReference}</Text>
      <Text style={{ ...layoutStyles.metaText, margin: 0 }}>Status: PENDING</Text>
    </>
  )

  const bodyContent = (
    <>
      <Section style={layoutStyles.lineItemsSection}>
        <Text style={layoutStyles.lineItemDescription}>
          {isCustomerEmail
            ? `Hi ${customer.first_name}, we've received your request${brand.response_time ? ` and will respond within ${brand.response_time}` : ""}. It is not a confirmed booking: no time is reserved and no payment is due.`
            : "You have a new event request to review in the admin. No time is reserved."}
        </Text>
      </Section>

      <Section style={layoutStyles.lineItemsSection}>
        <Text style={{ ...layoutStyles.lineItemDescription, fontWeight: 700, marginBottom: "0.75rem" }}>
          Event details
        </Text>
        {row("Date & time", `${booking.date} at ${booking.time}`)}
        {row("Event type", booking.event_type)}
        {row("Party size", `${booking.party_size} guests`)}
        {row("Location", `${booking.location_type} — ${booking.location_address}`)}
        {row("Menu", booking.menu)}
        {booking.notes ? row("Notes", booking.notes) : null}
        {booking.special_requirements ? row("Special requirements", booking.special_requirements) : null}
        {row("Quoted total", event.total_price)}
      </Section>

      {!isCustomerEmail && adminUrl ? (
        <Section style={{ ...layoutStyles.lineItemsSection, textAlign: "center" as const }}>
          <Row>
            <Column>
              <Button
                href={adminUrl}
                style={{
                  backgroundColor: "#16a34a",
                  color: "#fff",
                  padding: "12px 20px",
                  borderRadius: "6px",
                  fontWeight: 600,
                  marginRight: "8px",
                }}
              >
                Open admin
              </Button>
            </Column>
          </Row>
        </Section>
      ) : null}

      {isCustomerEmail ? (
        <Section style={layoutStyles.lineItemsSection}>
          <Text style={{ ...layoutStyles.lineItemDescription, fontWeight: 700, marginBottom: "0.5rem" }}>
            What happens next
          </Text>
          <Text style={layoutStyles.lineItemSubtext}>
            1. {brand.name} reviews your request
            <br />
            2. You hear back with an answer or a question
            <br />
            3. Nothing is booked until you have agreed the details together
          </Text>
        </Section>
      ) : null}
    </>
  )

  return (
    <TransactionalEmailLayout
      preview={
        isCustomerEmail
          ? "Your chef event request has been received"
          : "New chef event request received"
      }
      brandName={brand.name}
      headerLabel={isCustomerEmail ? "REQUEST RECEIVED" : "NEW REQUEST"}
      billToContent={billToContent}
      metaContent={metaContent}
      thankYouText={
        isCustomerEmail ? "Thank you for your request." : "Please review this request in admin."
      }
      brandContact={brand}
      year={year}
    >
      {bodyContent}
    </TransactionalEmailLayout>
  )
}

export const chefEventRequestedEmail = (props: ChefEventRequestedEmailProps) => (
  <ChefEventRequestedEmailComponent {...props} />
)
