/** The menu editor's request bodies, shared by the Admin menu routes. */
import { z } from "@medusajs/framework/zod"
import { MENU_STATUS_VALUES } from "../modules/menu/constants"

/**
 * An uploaded image's URL, or a path the storefront serves (`/assets/...`), as provisioned menus have. The
 * template's `z.string().url()` refused paths, so a provisioned menu could not be saved again.
 */
export const menuImageUrl = z
  .string()
  .max(2000)
  .regex(/^(\/(?!\/)|https?:\/\/)[^\s"'<>\\]+$/, "Use a /path or an http(s):// URL")

const courses = z.array(
  z.object({
    name: z.string().min(1, "Course name is required"),
    dishes: z.array(
      z.object({
        name: z.string().min(1, "Dish name is required"),
        description: z.string().nullish(),
        ingredients: z.array(
          z.object({ name: z.string().min(1, "Ingredient name is required"), optional: z.boolean().nullish() })
        ),
      })
    ),
  })
)

export const updateMenuSchema = z.object({
  name: z.string().min(1, "Menu name is required").optional(),
  status: z.enum(MENU_STATUS_VALUES).optional(),
  courses: courses.optional(),
  images: z.array(menuImageUrl).optional(),
  thumbnail: menuImageUrl.nullable().optional(),
  image_files: z.array(z.object({ url: menuImageUrl, file_id: z.string().optional() })).optional(),
})

export const createMenuSchema = updateMenuSchema.extend({ name: z.string().min(1, "Menu name is required") })

export const menuPricingSchema = z.object({
  prices: z.array(z.object({ experience_type_id: z.string().min(1), price_per_person: z.number().int().min(0) })),
  allow_tbd_pricing: z.boolean().default(false),
})
