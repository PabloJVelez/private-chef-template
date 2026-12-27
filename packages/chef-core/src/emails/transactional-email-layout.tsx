import type { ReactNode } from "react"
import { Body } from "@react-email/body"
import { Column } from "@react-email/column"
import { Container } from "@react-email/container"
import { Head } from "@react-email/head"
import { Html } from "@react-email/html"
import { Link } from "@react-email/link"
import { Preview } from "@react-email/preview"
import { Row } from "@react-email/row"
import { Section } from "@react-email/section"
import { Text } from "@react-email/text"
import { layoutColors, layoutStyles } from "./transactional-email-layout-styles"

export type TransactionalEmailLayoutProps = {
  preview?: string
  brandName: string
  headerLabel: string
  billToContent: ReactNode
  metaContent: ReactNode
  children: ReactNode
  thankYouText: string
  customNotes?: string
  /** The year of the copyright line: part of the stored message, so a retry renders the same email. */
  year: number
  brandContact: {
    name: string
    email: string
    phone: string
  }
}

export function TransactionalEmailLayout({
  preview = "",
  brandName,
  headerLabel,
  billToContent,
  metaContent,
  children,
  thankYouText,
  customNotes,
  year,
  brandContact,
}: TransactionalEmailLayoutProps) {
  return (
    <Html style={layoutStyles.main}>
      <Head />
      <Body style={layoutStyles.body}>
        {preview ? <Preview>{preview}</Preview> : null}
        <Section style={layoutStyles.headerSection}>
          <Container>
            <Row>
              <Column style={{ width: "70%" }}>
                <Text style={layoutStyles.headerTitle}>{brandName}</Text>
              </Column>
              <Column align="right" style={{ width: "30%" }}>
                <Text style={layoutStyles.headerLabel}>{headerLabel}</Text>
              </Column>
            </Row>
          </Container>
        </Section>

        <Section style={layoutStyles.infoSection}>
          <Row>
            <Column style={{ width: "50%", verticalAlign: "top" }}>
              {billToContent}
            </Column>
            <Column align="right" style={{ width: "50%", verticalAlign: "top" }}>
              {metaContent}
            </Column>
          </Row>
        </Section>

        {children}

        <Section style={layoutStyles.thankYouSection}>
          <Text style={layoutStyles.thankYouText}>{thankYouText}</Text>
          {customNotes ? (
            <Text style={layoutStyles.thankYouNotes}>{customNotes}</Text>
          ) : null}
        </Section>

        <Section style={layoutStyles.footerSection}>
          {brandContact.email || brandContact.phone ? (
            <Text style={layoutStyles.footerText}>
              Questions? Contact {brandContact.name} —{" "}
              {brandContact.email ? (
                <Link href={`mailto:${brandContact.email}`} style={{ color: layoutColors.accentGreen }}>
                  {brandContact.email}
                </Link>
              ) : null}
              {brandContact.email && brandContact.phone ? " | " : ""}
              {brandContact.phone}
            </Text>
          ) : null}
          <Text style={layoutStyles.footerCopyright}>
            © {year} {brandContact.name}. All rights reserved.
          </Text>
        </Section>
      </Body>
    </Html>
  )
}
