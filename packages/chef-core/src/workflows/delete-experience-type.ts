import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { CHEF_EVENT_MODULE } from "../modules/chef-event"
import type ChefEventModuleService from "../modules/chef-event/service"
import { EXPERIENCE_TYPE_MODULE } from "../modules/experience-type"
import type ExperienceTypeModuleService from "../modules/experience-type/service"
import { MENU_MODULE } from "../modules/menu"
import type MenuModuleService from "../modules/menu/service"

type DeleteExperienceTypeInput = { id: string }

/** Requests (of any status) and menu prices that refer to an experience keep it from being deleted. */
const refuseExperienceInUseStep = createStep(
  "refuse-experience-in-use-step",
  async ({ id }: DeleteExperienceTypeInput, { container }) => {
    const [, requests] = await container
      .resolve<ChefEventModuleService>(CHEF_EVENT_MODULE)
      .listAndCountChefEvents({ experience_type_id: id }, { select: ["id"], take: 1 })
    const [, prices] = await container
      .resolve<MenuModuleService>(MENU_MODULE)
      .listAndCountMenuExperiencePrices({ experience_type_id: id }, { select: ["id"], take: 1 })
    const uses = [
      requests && `${requests} event request${requests === 1 ? "" : "s"}`,
      prices && `${prices} menu price${prices === 1 ? "" : "s"}`,
    ].filter(Boolean)
    if (uses.length) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `This experience is used by ${uses.join(" and ")}, so it cannot be deleted. Turn off Active to hide it from the storefront.`
      )
    }
    return new StepResponse(undefined)
  }
)

const deleteExperienceTypeStep = createStep(
  "delete-experience-type-step",
  async ({ id }: DeleteExperienceTypeInput, { container }) => {
    await container.resolve<ExperienceTypeModuleService>(EXPERIENCE_TYPE_MODULE).retireExperienceType(id)
    return new StepResponse({ id, deleted: true })
  }
)

export const deleteExperienceTypeWorkflow = createWorkflow(
  "delete-experience-type-workflow",
  function (input: DeleteExperienceTypeInput) {
    refuseExperienceInUseStep(input)
    return new WorkflowResponse({ result: deleteExperienceTypeStep(input) })
  }
)
