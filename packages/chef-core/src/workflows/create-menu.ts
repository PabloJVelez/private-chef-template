import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { MENU_MODULE } from "../modules/menu"
import type MenuModuleService from "../modules/menu/service"
import type { MenuContentInput } from "../modules/menu/service"

const createMenuStep = createStep(
  "create-menu-step",
  async (input: MenuContentInput & { name: string }, { container }) => {
    const menu = await container.resolve<MenuModuleService>(MENU_MODULE).createMenuWithContent(input)
    return new StepResponse(menu, menu.id)
  },
  async (id, { container }) => {
    if (id) await container.resolve<MenuModuleService>(MENU_MODULE).deleteMenus([id])
  }
)

export const createMenuWorkflow = createWorkflow(
  "create-menu-workflow",
  function (input: MenuContentInput & { name: string }) {
    return new WorkflowResponse({ menu: createMenuStep(input) })
  }
)
