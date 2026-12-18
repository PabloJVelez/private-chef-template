/**
 * Read-only menu list for the two-chef pilot. No create, edit, duplicate or delete actions: menu writes are
 * deferred in the pilot. Calls the same-origin Admin API with the dashboard's session.
 */
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Badge, Container, Heading, Table, Text } from "@medusajs/ui"
import { useEffect, useState } from "react"

type Menu = {
  id: string
  name: string
  status: string
  courses?: unknown[]
  menu_experience_prices?: { experience_type_id: string; price_per_person: number | string }[]
}

const MenusPage = () => {
  const [menus, setMenus] = useState<Menu[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    fetch("/admin/menus?limit=50", { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Menus could not be loaded (HTTP ${res.status})`)
        return res.json()
      })
      .then((body) => live && setMenus(body.menus ?? []))
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)))
    return () => {
      live = false
    }
  }, [])

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h1">Menus</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Read-only in this pilot.
        </Text>
      </div>
      <div className="px-6 py-4" data-testid="chef-menus">
        {error && <Text className="text-ui-fg-error">{error}</Text>}
        {!error && menus === null && <Text>Loading…</Text>}
        {menus && menus.length === 0 && <Text>No menus yet.</Text>}
        {menus && menus.length > 0 && (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Name</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell>Courses</Table.HeaderCell>
                <Table.HeaderCell>Price rows</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {menus.map((menu) => (
                <Table.Row key={menu.id}>
                  <Table.Cell>{menu.name}</Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall">{menu.status}</Badge>
                  </Table.Cell>
                  <Table.Cell>{menu.courses?.length ?? 0}</Table.Cell>
                  <Table.Cell>{menu.menu_experience_prices?.length ?? 0}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        )}
      </div>
    </Container>
  )
}

export const config = defineRouteConfig({ label: "Menus" })

export default MenusPage
