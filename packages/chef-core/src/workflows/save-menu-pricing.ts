import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { EXPERIENCE_TYPE_MODULE } from "../modules/experience-type"
import type ExperienceTypeModuleService from "../modules/experience-type/service"
import { MENU_MODULE } from "../modules/menu"
import type MenuModuleService from "../modules/menu/service"
import type { MenuPriceInput } from "../modules/menu/service"

type SaveMenuPricingInput = { menu_id: string; prices: MenuPriceInput[]; allow_tbd_pricing: boolean }

const checkExperiencesStep = createStep(
  "check-priced-experiences-step",
  async ({ prices }: SaveMenuPricingInput, { container }) => {
    const ids = prices.map((price) => price.experience_type_id)
    const found = ids.length
      ? await container
          .resolve<ExperienceTypeModuleService>(EXPERIENCE_TYPE_MODULE)
          .listExperienceTypes({ id: ids }, { select: ["id"], take: ids.length })
      : []
    const known = new Set(found.map((experience) => experience.id))
    if (ids.some((id) => !known.has(id))) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "One of the priced experiences no longer exists. Reload the page.")
    }
    return new StepResponse(undefined)
  }
)

/** One transaction of the menu module: the price list and the "no listed price" setting change together. */
const saveMenuPricingStep = createStep(
  "save-menu-pricing-step",
  async ({ menu_id, ...input }: SaveMenuPricingInput, { container }) =>
    new StepResponse(await container.resolve<MenuModuleService>(MENU_MODULE).saveMenuPricing(menu_id, input))
)

export const saveMenuPricingWorkflow = createWorkflow("save-menu-pricing-workflow", function (input: SaveMenuPricingInput) {
  checkExperiencesStep(input)
  return new WorkflowResponse({ prices: saveMenuPricingStep(input) })
})
