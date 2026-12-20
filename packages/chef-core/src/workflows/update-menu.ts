import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { MENU_MODULE } from "../modules/menu"
import type MenuModuleService from "../modules/menu/service"
import type { MenuContentInput } from "../modules/menu/service"

type UpdateMenuWorkflowInput = MenuContentInput & { id: string }

/** The only step, and one transaction of the menu module: a failed save has nothing to compensate. */
const updateMenuStep = createStep(
  "update-menu-step",
  async ({ id, ...input }: UpdateMenuWorkflowInput, { container }) =>
    new StepResponse(await container.resolve<MenuModuleService>(MENU_MODULE).updateMenuWithContent(id, input))
)

export const updateMenuWorkflow = createWorkflow(
  "update-menu-workflow",
  function (input: UpdateMenuWorkflowInput) {
    return new WorkflowResponse({ menu: updateMenuStep(input) })
  }
)
