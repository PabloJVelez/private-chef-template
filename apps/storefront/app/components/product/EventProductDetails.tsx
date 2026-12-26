import { getChefConfig } from '@libs/config/chef/chef-config';
import { Container } from '@app/components/common/container/Container';
import { Button, type ButtonProps } from '@app/components/common/buttons/Button';
import ArrowUpOnSquareIcon from '@heroicons/react/24/outline/ArrowUpOnSquareIcon';
import CalendarDaysIcon from '@heroicons/react/24/outline/CalendarDaysIcon';
import ClockIcon from '@heroicons/react/24/outline/ClockIcon';
import { SubmitButton } from '@app/components/common/remix-hook-form/buttons/SubmitButton';
import { QuantitySelector } from '@app/components/common/remix-hook-form/field-groups/QuantitySelector';
import { Share } from '@app/components/share';
import { useCart } from '@app/hooks/useCart';
import { FetcherKeys } from '@libs/util/fetcher-keys';
import { formatPrice, getVariantPrices } from '@libs/util/prices';
import { getEventTypeDisplayName } from '@libs/constants/pricing';
import { isEventProduct, parseEventSku, getEventVariant } from '@libs/util/products';
import type { StoreChefEventDTO } from '@libs/util/server/data/chef-events.server';
import { StoreProduct, StoreProductVariant } from '@medusajs/types';
import { useCallback, useMemo, useRef, type Ref } from 'react';
import { useFetcher } from 'react-router';
import { RemixFormProvider, useRemixForm } from 'remix-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';

type InitializeEventCartFormFields = {
  productId: string
  options: Record<string, string>
  quantity: number
}

type InitializeEventCartFormProps = {
  productId: string
  eventVariant: StoreProductVariant | undefined
  inventoryQuantity: number
  defaultTicketQuantity: number
  eventVariantOptions: Record<string, string>
  /** True only for the first checkout wave: pending charges and no paid charge rows yet. */
  requireMinimumTicketQuantity: boolean
  minimumTickets: number
  ticketMinQuantity: number
  eventId: string
  isSoldOut: boolean
  isAddingToCart: boolean
  onSubmit: () => void
  formRef: Ref<HTMLFormElement>
  /** Same fetcher instance as parent so submit state stays in one place */
  fetcher: ReturnType<typeof useFetcher>
}

/**
 * Owns remix-hook-form for initialize-cart. Remounted via `key` on parent when
 * defaults / validation bounds change — avoids useEffect + form.reset loops.
 */
function InitializeEventCartForm({
  productId,
  eventVariant,
  inventoryQuantity,
  defaultTicketQuantity,
  eventVariantOptions,
  requireMinimumTicketQuantity,
  minimumTickets,
  ticketMinQuantity,
  eventId,
  isSoldOut,
  isAddingToCart,
  onSubmit,
  formRef,
  fetcher,
}: InitializeEventCartFormProps) {
  const addToCartSchema = useMemo(() => {
    const quantityMax = Math.max(1, inventoryQuantity)
    const quantityMin = requireMinimumTicketQuantity ? Math.max(1, minimumTickets) : 1
    return z.object({
      productId: z.string(),
      options: z.record(z.string()),
      quantity: z.number().min(quantityMin).max(quantityMax),
    })
  }, [requireMinimumTicketQuantity, minimumTickets, inventoryQuantity])

  const form = useRemixForm<InitializeEventCartFormFields>({
    resolver: zodResolver(addToCartSchema),
    defaultValues: {
      productId,
      options: eventVariantOptions,
      quantity: defaultTicketQuantity,
    },
  })

  const FetcherForm = fetcher.Form

  return (
    <RemixFormProvider {...form}>
      <FetcherForm
        id="addToCartForm"
        ref={formRef}
        method="post"
        action={`/api/events/${eventId}/initialize-cart`}
        onSubmit={onSubmit}
      >
        <input type="hidden" name="productId" value={productId} />
        {Object.entries(eventVariantOptions).map(([optionId, value]) => (
          <input key={optionId} type="hidden" name={`options.${optionId}`} value={value} />
        ))}

        <div className="space-y-4">
          {!isSoldOut && (
            <QuantitySelector
              variant={eventVariant}
              customInventoryQuantity={inventoryQuantity}
              minQuantity={ticketMinQuantity}
              formatQuantity={(count) => `${count} ${count === 1 ? 'Ticket' : 'Tickets'}`}
            />
          )}

          <SubmitButton
            disabled={isSoldOut || isAddingToCart}
            size="lg"
            className="w-full !rounded-lg bg-primary-800 font-semibold shadow-sm hover:bg-primary-900"
          >
            {isAddingToCart ? 'Adding to Cart...' : isSoldOut ? 'Sold Out' : 'Purchase Tickets'}
          </SubmitButton>
        </div>
      </FetcherForm>
    </RemixFormProvider>
  )
}

function ShareEventButton(props: ButtonProps) {
  return (
    <Button {...props} variant="ghost" className="min-h-11 font-medium text-primary-700 hover:text-primary-900">
      <ArrowUpOnSquareIcon aria-hidden="true" className="h-5 w-5" />
      Share This Event
    </Button>
  );
}

export interface EventProductDetailsProps {
  product: StoreProduct;
  chefEvent?: StoreChefEventDTO | null;
  menu?: { id: string; title?: string; courses?: Array<{ id: string }> } | null;
}

export const EventProductDetails = ({ product, chefEvent, menu }: EventProductDetailsProps) => {
  const formRef = useRef<HTMLFormElement>(null);
  const addToCartFetcher = useFetcher<any>({ key: FetcherKeys.cart.createLineItem });
  const { toggleCartDrawer, cart } = useCart();

  const eventVariant = getEventVariant(product);
  const eventInfo = eventVariant?.sku ? parseEventSku(eventVariant.sku) : null;

  if (!isEventProduct(product) || !eventInfo) {
    return null; // Not an event product, don't render
  }

  const isAddingToCart = ['submitting', 'loading'].includes(addToCartFetcher.state);

  // Get inventory quantity with fallback
  const getInventoryQuantity = () => {
    if (eventVariant?.inventory_quantity !== undefined && eventVariant?.inventory_quantity !== null) {
      if (eventVariant.inventory_quantity === 0 && eventVariant.manage_inventory) {
        return chefEvent?.partySize || 10; // Use party size as fallback
      }
      return eventVariant.inventory_quantity;
    }
    // Fallback: if manage_inventory is true but no quantity, assume it's available
    if (eventVariant?.manage_inventory) {
      return 10; // Default to 10 tickets available
    }
    return 0;
  };

  const inventoryQuantity = getInventoryQuantity();
  const isSoldOut = inventoryQuantity <= 0;

  const eventVariantOptions = useMemo(() => {
    if (!eventVariant?.options) return {};

    const options: Record<string, string> = {};
    eventVariant.options.forEach((option) => {
      if (option.option_id && option.value) {
        options[option.option_id] = option.value;
      }
    });

    return options;
  }, [eventVariant]);

  const paymentSummary = chefEvent?.paymentSummary

  const hasPendingCharges =
    paymentSummary != null &&
    Array.isArray(paymentSummary.pendingCharges) &&
    paymentSummary.pendingCharges.length > 0

  const minimumTickets = paymentSummary?.minimumInitialTicketQuantity ?? 1

  const enforceMinimumTicketsForCharges = Boolean(
    hasPendingCharges &&
      paymentSummary != null &&
      (paymentSummary.minimumTicketsRequiredWithPendingCharges ?? true),
  )

  const defaultTicketQuantity = useMemo(() => {
    if (inventoryQuantity <= 0) return 1
    if (enforceMinimumTicketsForCharges) {
      if (minimumTickets > inventoryQuantity) {
        return Math.max(1, inventoryQuantity)
      }
      return Math.min(Math.max(minimumTickets, 1), inventoryQuantity)
    }
    return 1
  }, [inventoryQuantity, enforceMinimumTicketsForCharges, minimumTickets])

  /** Floor for ticket select; may exceed inventory (selector shows no options — cannot satisfy checkout). */
  const ticketMinQuantity = useMemo(() => {
    if (!enforceMinimumTicketsForCharges) return 1
    return Math.max(1, minimumTickets)
  }, [enforceMinimumTicketsForCharges, minimumTickets])

  const ticketsInCartForEvent = useMemo(() => {
    if (!cart?.items?.length || !chefEvent?.id) return 0
    for (const item of cart.items) {
      const m = item.metadata as Record<string, unknown> | undefined
      if (m?.chef_event_id !== chefEvent.id) continue
      if (m?.kind === 'chef_event_ticket') {
        return Number(item.quantity) || 0
      }
    }
    return 0
  }, [cart?.items, chefEvent?.id])

  const showMinimumTicketsRow =
    enforceMinimumTicketsForCharges &&
    minimumTickets > 1 &&
    ticketsInCartForEvent < minimumTickets

  /** Remount initialize-cart form when server-driven bounds / defaults change (no useEffect reset). */
  const initializeCartFormKey = useMemo(
    () =>
      [
        product.id,
        chefEvent?.id ?? '',
        String(inventoryQuantity),
        String(defaultTicketQuantity),
        hasPendingCharges ? '1' : '0',
        enforceMinimumTicketsForCharges ? '1' : '0',
        String(minimumTickets),
        String(ticketMinQuantity),
        Object.keys(eventVariantOptions)
          .sort()
          .map((k) => `${k}:${eventVariantOptions[k]}`)
          .join(','),
      ].join('|'),
    [
      product.id,
      chefEvent?.id,
      inventoryQuantity,
      defaultTicketQuantity,
      hasPendingCharges,
      enforceMinimumTicketsForCharges,
      minimumTickets,
      ticketMinQuantity,
      eventVariantOptions,
    ],
  )

  // The generated description continues with the event type and address after the time.
  const eventDateTime = product.description?.match(/\bon (.+?) at (\d{1,2}:\d{2}(?: ?[AP]M)?)/i);
  const pricePerPerson = eventVariant ? getVariantPrices(eventVariant).original || 0 : 0;
  const ticketPrice = formatPrice(pricePerPerson, { currency: 'usd' });
  const chef = getChefConfig();

  // Handle add to cart submission
  const handleAddToCart = useCallback(() => {
    toggleCartDrawer(true);
  }, [toggleCartDrawer]);

  return (
    <Container className="py-8 text-primary-900 md:py-12 lg:py-16">
      <div className="mx-auto max-w-5xl">
        <h1 className="mb-6 text-center font-italiana text-4xl md:mb-10 md:text-5xl">Private Chef Event</h1>

        <div className="grid gap-6 md:grid-cols-2 md:items-start lg:gap-8">
          <section className="min-w-0 rounded-lg border border-primary-200 bg-white p-5 sm:p-6">
            <h2 className="mb-4 text-xl font-semibold">Event Details</h2>
            {eventDateTime && (
              <div className="mb-5 flex flex-wrap gap-4 rounded-lg bg-primary-50 p-4">
                <div className="flex flex-1 items-center gap-3">
                  <CalendarDaysIcon aria-hidden="true" className="h-6 w-6 shrink-0 text-accent-50" />
                  <dl>
                    <dt className="text-sm text-primary-600">Date</dt>
                    <dd className="font-semibold">{eventDateTime[1]}</dd>
                  </dl>
                </div>
                <div className="flex flex-1 items-center gap-3">
                  <ClockIcon aria-hidden="true" className="h-6 w-6 shrink-0 text-accent-50" />
                  <dl>
                    <dt className="text-sm text-primary-600">Time</dt>
                    <dd className="whitespace-nowrap font-semibold">{eventDateTime[2]}</dd>
                  </dl>
                </div>
              </div>
            )}
            <dl className="space-y-3">
              <div className="flex justify-between gap-4">
                <dt className="text-primary-600">Event Type</dt>
                <dd className="min-w-0 break-words text-right font-medium">
                  {getEventTypeDisplayName(chefEvent?.eventType || eventInfo.type)}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-primary-600">Price per Person</dt>
                <dd className="font-semibold tabular-nums">{ticketPrice}</dd>
              </div>
              {menu && (
                <div className="flex justify-between gap-4 border-t border-primary-200 pt-3">
                  <dt className="text-primary-600">Menu</dt>
                  <dd className="min-w-0 break-words text-right font-medium">
                    {menu.title}
                    {menu.courses && menu.courses.length > 0 && (
                      <span className="block text-sm text-primary-600">
                        {menu.courses.length} {menu.courses.length === 1 ? 'course' : 'courses'}
                      </span>
                    )}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          <section className="min-w-0 space-y-5 rounded-lg border border-primary-200 bg-white p-5 sm:p-6 md:row-span-2">
            <h2 className="text-xl font-semibold">Purchase Event Tickets</h2>
            <div className="space-y-3 rounded-lg border border-accent-200 bg-accent-50 p-4 text-white tabular-nums sm:p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>Available Tickets</span>
                <span className="font-semibold">{inventoryQuantity} remaining</span>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>Price per Ticket</span>
                <span className="text-xl font-semibold">{ticketPrice}</span>
              </div>
              {paymentSummary && hasPendingCharges && (
                <>
                  {showMinimumTicketsRow && (
                    <div className="flex items-baseline justify-between gap-3">
                      <span>Minimum Tickets Due Now</span>
                      <span className="font-semibold">{minimumTickets}</span>
                    </div>
                  )}
                  <div className="space-y-2 border-t border-accent-200 pt-3">
                    <h3 className="font-semibold">One-time event charges</h3>
                    {paymentSummary.pendingCharges.map((charge) => (
                      <div key={charge.id} className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 break-words">{charge.name}</span>
                        <span className="font-medium">{formatPrice(charge.amount / 100, { currency: 'usd' })}</span>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-t border-accent-200 pt-3 font-semibold">
                    <span>{enforceMinimumTicketsForCharges ? 'Due Now (minimum)' : 'Due now (additional charges)'}</span>
                    <span className="text-xl">
                      {formatPrice((paymentSummary.dueNowMinimumTotal ?? 0) / 100, { currency: 'usd' })}
                    </span>
                  </div>
                </>
              )}
            </div>

            <InitializeEventCartForm
              key={initializeCartFormKey}
              productId={product.id}
              eventVariant={eventVariant}
              inventoryQuantity={inventoryQuantity}
              defaultTicketQuantity={defaultTicketQuantity}
              eventVariantOptions={eventVariantOptions}
              requireMinimumTicketQuantity={enforceMinimumTicketsForCharges}
              minimumTickets={minimumTickets}
              ticketMinQuantity={ticketMinQuantity}
              eventId={eventInfo.eventId}
              isSoldOut={isSoldOut}
              isAddingToCart={isAddingToCart}
              onSubmit={handleAddToCart}
              formRef={formRef}
              fetcher={addToCartFetcher}
            />

            <div className="border-t border-primary-200 pt-2 text-center">
              <Share
                itemType="product"
                ButtonComponent={ShareEventButton}
                shareData={{
                  title: product.title,
                  text: `Join me for an exclusive chef experience: ${product.title}`,
                }}
              />
            </div>
          </section>

          <div className="min-w-0 space-y-5 break-words px-1">
            <section className="flex items-start gap-4">
              <img src={chef.portrait} alt="" className="h-16 w-16 shrink-0 rounded-full object-cover sm:h-20 sm:w-20" />
              <div className="min-w-0">
                <h2 className="text-lg font-semibold">{chef.displayName}</h2>
                <p className="text-sm font-medium text-accent-50">{chef.tagline}</p>
                <p className="mt-2 text-sm leading-relaxed text-primary-600">{chef.bio.short}</p>
              </div>
            </section>

            <section className="border-t border-primary-200 pt-5">
              <h2 className="mb-2 text-lg font-semibold">Important Information</h2>
              <ul className="list-disc space-y-1 pl-5 text-sm text-primary-600 marker:text-accent-50">
                <li>All dietary restrictions will be accommodated</li>
                <li>Chef will arrive 30 minutes before event time</li>
                <li>Review your tickets and payment details at checkout</li>
              </ul>
            </section>
          </div>
        </div>
      </div>
    </Container>
  );
};
