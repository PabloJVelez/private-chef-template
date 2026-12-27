import { useState } from "react"
import { Badge, Button, Text, toast, usePrompt } from "@medusajs/ui"
import { Link } from "react-router-dom"
import { refusalOf, useAdminRefundTicketOrderMutation, useAdminTicketSalesMutation } from "../../../hooks/chef-events"
import type { AdminRevisedChefEventDTO, AdminTicketMail, AdminTicketSale } from "../../../sdk/admin-chef-events"

type Color = "green" | "orange" | "red" | "grey" | "blue"
/** An order is never shown as paid because it exists: only a recorded capture is. */
const PAYMENT: Record<AdminTicketSale["payment"], [string, Color]> = {
  none: ["Payment not started", "grey"],
  awaiting: ["Payment unconfirmed", "grey"],
  authorized: ["Authorized, not charged", "blue"],
  captured: ["Paid", "green"],
  partially_refunded: ["Partly refunded", "orange"],
  refund_pending: ["Refund pending", "orange"],
  refunded: ["Refunded", "grey"],
  voided: ["Authorization released", "grey"],
  unresolved: ["Payment unclear", "red"],
}
/** Only the email service's answer is known, so no state here says that an email arrived. */
const MAIL: Record<AdminTicketMail["state"], [string, Color]> = {
  missing: ["not queued yet", "orange"],
  queued: ["queued", "blue"],
  accepted: ["accepted by email service", "green"],
  failed: ["failed", "red"],
  uncertain: ["uncertain", "orange"],
  stopped: ["stopped, not sent", "grey"],
  off: ["not sent, receipts were off", "grey"],
}
const mailLabel = (mail: AdminTicketMail) => `${MAIL[mail.state][0]}${mail.needsCheck ? ", use Check Payments" : mail.retrying && mail.state !== "queued" ? ", trying again" : ""}`
const orderLabel = (sale: AdminTicketSale) =>
  sale.order === "none" ? (sale.expiresAt && Date.parse(sale.expiresAt) <= Date.now() ? "Checkout expired" : "In checkout") : sale.order === "cancelled" ? "Order cancelled" : "Ordered"

/** Phase 5.2D: a booking's seats, orders and payments, with the booking's explicit checkout approval. */
export const TicketSales = ({ chefEvent }: { chefEvent: AdminRevisedChefEventDTO }) => {
  const sales = chefEvent.ticketSales!
  const change = useAdminTicketSalesMutation(chefEvent.id, sales.stripeMode)
  const refund = useAdminRefundTicketOrderMutation(chefEvent.id)
  const prompt = usePrompt()
  const busy = change.isPending || refund.isPending
  const [problem, setProblem] = useState<string>()
  const money = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: sales.currency.toUpperCase() })
  const live = sales.sales.filter((s) => !s.settled)
  const unsent = sales.sales.some((s) => s.mail.some((m) => m.needsCheck))
  const told = (sale: AdminTicketSale) => (sales.receipts && sale.mail.length > 0 ? "The buyer gets a refund notice by email." : "The guest is not emailed.")
  // The booking ended first and a sale is still there: the time stays reserved until somebody settles the money
  const conflict = chefEvent.status === "cancelled" && live.length > 0

  const run = async (action: "open" | "stop" | "check") => {
    setProblem(undefined)
    try {
      const { unanswered } = await change.mutateAsync(action)
      if (action !== "check") toast.success(action === "open" ? "Ticket Checkout Opened" : "Ticket Checkout Stopped")
      else if (unanswered) setProblem(`${unanswered} ${unanswered === 1 ? "sale is" : "sales are"} still unclear. Amounts shown are the last recorded, not a fresh confirmation. Try again later.`)
      else toast.success("Payments Checked", { description: "Nothing was charged or refunded." })
    } catch (error) {
      setProblem(refusalOf(error)?.message ?? "The answer was lost. Review the state shown here, then try again if it is needed.")
    }
  }

  const giveBack = async (sale: AdminTicketSale) => {
    const amount = money(sale.paidCents)
    const confirmed = await prompt({
      title: sale.paidCents ? `Refund ${amount} and cancel order #${sale.displayId}?` : `Cancel order #${sale.displayId}?`,
      description: `${sale.paidCents ? `${amount} goes back to ${sale.email}.` : sale.payment === "authorized" ? "The card authorization is released. Nothing was charged." : "Nothing is left to refund."} The ${sale.seats === 1 ? "seat becomes" : `${sale.seats} seats become`} free again. This cannot be undone. ${sale.paidCents ? told(sale) : "The guest is not emailed."}`,
      confirmText: sale.paidCents ? "Refund and Cancel Order" : "Cancel Order",
      cancelText: "Keep Order",
    })
    if (!confirmed) return
    setProblem(undefined)
    try {
      const { refund: result } = await refund.mutateAsync({ orderId: sale.orderId!, expectedRefundCents: sale.paidCents })
      if (result === "pending") setProblem("The refund was sent but has not arrived yet, so the order is still open. Finish it here once it has.")
      else toast.success("Order Cancelled", { description: result === "done" ? `${amount} was refunded. ${told(sale)}` : "Nothing was refunded. The guest is not emailed." })
    } catch (error) {
      setProblem(refusalOf(error)?.message ?? "The answer was lost. Try the same action again: it cannot refund twice.")
    }
  }

  return (
    <section aria-label="Ticket sales" className="space-y-3 rounded-md border border-ui-border-base px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Text size="small" weight="plus">Ticket sales</Text>
          <Badge size="2xsmall" color={sales.open ? "green" : "grey"}>{sales.open ? (sales.blocked ? "Checkout blocked" : sales.stripeMode === "live" ? "Live checkout open" : "Test checkout open") : "Closed"}</Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          {(live.length > 0 || unsent) && <Button size="small" variant="secondary" onClick={() => run("check")} disabled={busy}>Check Payments</Button>}
          {sales.open ? (
            <Button size="small" variant="secondary" onClick={() => run("stop")} disabled={busy}>Stop Sales</Button>
          ) : (
            sales.available && chefEvent.status === "confirmed" && <Button size="small" onClick={() => run("open")} disabled={busy || Boolean(sales.blocked)}>{sales.stripeMode === "live" ? "Open Live Checkout" : "Open Test Checkout"}</Button>
          )}
        </div>
      </div>
      <Text size="small">
        {sales.seats.left} of {sales.seats.total} seats left ({money(sales.leftCents)}). {sales.seats.sold} in orders ({money(sales.soldCents)}), {sales.seats.held} held in checkouts.
        {sales.available && (sales.stripeMode === "live" ? " Live Stripe payments. Opening checkout lets guests pay real money." : sales.stripeMode === "test" ? " Stripe sandbox. Only use test cards." : " Payments are simulated: no card is charged.")}
      </Text>
      {sales.open && sales.checkoutUrl && (
        <Text size="small">Private guest link: <a className="break-all underline" target="_blank" rel="noreferrer" href={sales.checkoutUrl}>{sales.checkoutUrl}</a></Text>
      )}
      {(sales.receipts || sales.sales.some((s) => s.mail.length > 0)) && (
        <Text size="small">
          {sales.receipts ? "Each buyer is emailed a receipt for their own payment, and a notice of each refund." : "Receipts are off: buyers are not emailed."} A receipt does not show that the whole booking is paid.
        </Text>
      )}
      {conflict && (
        <div role="alert" className="rounded-md border border-ui-tag-orange-border bg-ui-tag-orange-bg px-3 py-2">
          <Text size="small" weight="plus">This booking is cancelled, but {live.reduce((n, s) => n + s.seats, 0)} of its tickets are still sold or held.</Text>
          <Text size="small">
            Nothing was refunded automatically. Use Check Payments. Then refund and cancel each order here. A paid checkout without an order has to be refunded in Stripe. After that, Finish Cancellation.
          </Text>
        </div>
      )}
      {!conflict && (sales.problem ?? (chefEvent.status === "confirmed" ? sales.blocked : null)) && <Text size="small" role="alert" className="text-ui-fg-error">{sales.problem ?? sales.blocked}</Text>}
      {sales.sales.length > 0 && <Text size="small">Payment statuses are the last recorded. Check Payments refreshes active sales and checks missing or interrupted notices.</Text>}
      {sales.sales.length > 0 && (
        <ul className="divide-y">
          {sales.sales.map((sale) => (
            <li key={sale.orderId ?? sale.cartId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <Text size="small" className="break-all">
                {sale.orderId ? <Link className="text-ui-fg-interactive" to={`/orders/${sale.orderId}`}>Order #{sale.displayId}</Link> : "Checkout"}
                {" · "}{sale.seats} {sale.seats === 1 ? "seat" : "seats"} · {money(sale.cents)}{sale.email ? ` · ${sale.email}` : ""}
              </Text>
              <span className="flex flex-wrap items-center gap-2">
                <Badge size="2xsmall" color="grey">{orderLabel(sale)}</Badge>
                {sale.order === "none" && sale.payment === "awaiting" && sale.cartId && change.data?.authorizationHolds?.includes(sale.cartId) ? (
                  <Badge size="2xsmall" color="orange">Last check: authorized, no order</Badge>
                ) : (
                  <Badge size="2xsmall" color={PAYMENT[sale.payment][1]}>{PAYMENT[sale.payment][0]}</Badge>
                )}
                {sale.order === "placed" && !sale.problem && (
                  <Button size="small" variant="secondary" disabled={busy} onClick={() => giveBack(sale)}>{sale.paidCents ? "Refund and Cancel" : "Cancel Order"}</Button>
                )}
              </span>
              {sale.mail.length > 0 && (
                <ul aria-label={`Emails of order #${sale.displayId}`} className="flex w-full flex-wrap gap-x-4 gap-y-1">
                  {sale.mail.map((mail, i) => (
                    <li key={i} className="flex items-center gap-2">
                      <Text size="xsmall">{mail.kind === "receipt" ? "Receipt" : "Refund notice"} ({money(mail.cents)})</Text>
                      <Badge size="2xsmall" color={MAIL[mail.state][1]}>{mailLabel(mail)}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {problem && <Text size="small" role="alert" className="text-ui-fg-error">{problem}</Text>}
    </section>
  )
}
