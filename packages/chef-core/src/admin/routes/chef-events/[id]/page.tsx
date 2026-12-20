import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Badge, Container, Heading } from "@medusajs/ui"
import { useParams, type UIMatch } from "react-router-dom"
import { ChefEventDetails } from "../components/chef-event-details"
import { MenuDetails } from "../components/menu-details"
import { AttributionDetails } from "../components/attribution-details"
import { useAdminRetrieveChefEvent } from "../../../hooks/chef-events"
import type { AdminChefEventDTO } from "../../../sdk/admin-chef-events"
import { STATUS_COLORS, statusOptions } from "../schemas"

const chefEventDisplayName = (event: AdminChefEventDTO) => {
  const parts = [event.firstName, event.lastName].filter(Boolean)
  const name = parts.join(" ").trim()
  return name.length > 0 ? name : event.email
}

const ChefEventDetailBreadcrumb = (props: UIMatch<unknown>) => {
  const id = props.params?.id as string | undefined
  const { data: chefEvent } = useAdminRetrieveChefEvent(id ?? "", { enabled: Boolean(id) })
  if (!chefEvent) {
    return null
  }
  return <span>{chefEventDisplayName(chefEvent)}</span>
}

/**
 * The template's event page without its commands (accept, reject, edit, send receipt, customize or revert the menu,
 * resend email): their routes are not registered in chef-core, so nothing here could perform them.
 */
const ChefEventDetailPage = () => {
  const { id } = useParams<{ id: string }>()
  const { data: chefEvent, isLoading } = useAdminRetrieveChefEvent(id!)

  if (isLoading) {
    return (
      <Container className="p-6">
        <div>Loading...</div>
      </Container>
    )
  }

  if (!chefEvent) {
    return (
      <Container className="p-6">
        <div>Chef event not found</div>
      </Container>
    )
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h1">
          Chef Event - {chefEventDisplayName(chefEvent)}
        </Heading>
        <Badge color={STATUS_COLORS[chefEvent.status]}>
          {statusOptions.find((option) => option.value === chefEvent.status)?.label ?? chefEvent.status}
        </Badge>
      </div>

      <div className="p-6 space-y-6">
        <ChefEventDetails
          chefEvent={chefEvent}
          marketingTabExtra={<AttributionDetails attribution={chefEvent.attribution} />}
          menuTabExtra={
            <MenuDetails templateProductId={chefEvent.templateProductId} eventMenuId={chefEvent.eventMenuId} />
          }
        />
      </div>
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Chef Event Details",
})

export const handle = {
  breadcrumb: (match: UIMatch<unknown>) => <ChefEventDetailBreadcrumb {...match} />,
}

export default ChefEventDetailPage
