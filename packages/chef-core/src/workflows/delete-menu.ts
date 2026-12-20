import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { CHEF_EVENT_MODULE } from "../modules/chef-event"
import type ChefEventModuleService from "../modules/chef-event/service"
import { MENU_MODULE } from "../modules/menu"
import type MenuModuleService from "../modules/menu/service"

type DeleteMenuWorkflowInput = { id: string }

/** A request shows the menu it was made for: that menu can be hidden (inactive), not deleted. */
const refuseMenuInUseStep = createStep(
  "refuse-menu-in-use-step",
  async ({ id }: DeleteMenuWorkflowInput, { container }) => {
    const [, count] = await container
      .resolve<ChefEventModuleService>(CHEF_EVENT_MODULE)
      .listAndCountChefEvents({ $or: [{ templateProductId: id }, { eventMenuId: id }] }, { select: ["id"], take: 1 })
    if (count > 0) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `This menu belongs to ${count} event request${count === 1 ? "" : "s"}, so it cannot be deleted. Set its status to Inactive to hide it from the storefront.`
      )
    }
    return new StepResponse(undefined)
  }
)

const deleteMenuStep = createStep("delete-menu-step", async ({ id }: DeleteMenuWorkflowInput, { container }) => {
  const menuModuleService = container.resolve<MenuModuleService>(MENU_MODULE)
  await menuModuleService.retrieveMenu(id)
  // cascades to courses, dishes, ingredients, images and prices
  await menuModuleService.deleteMenus([id])
  return new StepResponse({ id, deleted: true })
})

export const deleteMenuWorkflow = createWorkflow("delete-menu-workflow", function (input: DeleteMenuWorkflowInput) {
  refuseMenuInUseStep(input)
  return new WorkflowResponse({ result: deleteMenuStep(input) })
})
