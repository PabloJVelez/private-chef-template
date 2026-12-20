import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Container, Heading, FocusModal, toast } from "@medusajs/ui"
import { MenuList } from "./components/menu-list"
import { MenuForm } from "./components/menu-form"
import { useAdminCreateMenuMutation } from "../../hooks/menus"
import { useState } from "react"
import type { AdminCreateMenuDTO } from "../../sdk/admin-menus"

const MenusPage = () => {
  const [showCreateModal, setShowCreateModal] = useState(false)
  const createMenu = useAdminCreateMenuMutation()

  const handleCreateMenu = async (data: AdminCreateMenuDTO) => {
    try {
      await createMenu.mutateAsync(data)
      setShowCreateModal(false)
      toast.success("Menu Created", {
        description: "The menu has been created successfully.",
        duration: 3000,
      })
    } catch (error) {
      console.error("Error creating menu:", error)
      toast.error("Creation Failed", {
        description: error instanceof Error && error.message ? error.message : "There was an error creating the menu. Please try again.",
        duration: 5000,
      })
    }
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h1">Menus</Heading>
      </div>
      
      <MenuList onCreateMenu={() => setShowCreateModal(true)} />
      
      {showCreateModal && (
        <FocusModal open onOpenChange={setShowCreateModal}>
          <FocusModal.Content>
            <FocusModal.Header>
              <FocusModal.Title>Create Menu</FocusModal.Title>
            </FocusModal.Header>
            <FocusModal.Body>
              <MenuForm 
                onSubmit={handleCreateMenu}
                isLoading={createMenu.isPending}
                onCancel={() => setShowCreateModal(false)}
              />
            </FocusModal.Body>
          </FocusModal.Content>
        </FocusModal>
      )}
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Menus",
})

export const handle = {
  breadcrumb: () => "Menus",
}

export default MenusPage 