import type { Context } from "@medusajs/framework/types"
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex"
import { InjectTransactionManager, MedusaContext, MedusaError, MedusaService } from "@medusajs/framework/utils"
import { Menu } from "./models/menu"
import { Course } from "./models/course"
import { Dish } from "./models/dish"
import { Ingredient } from "./models/ingredient"
import { MenuImage } from "./models/menu-image"
import { MenuExperiencePrice } from "./models/menu-experience-price"
import { DEFAULT_MENU_STATUS, type MenuStatus } from "./constants"

const MENU_FULL_RELATIONS = [
  "courses",
  "courses.dishes",
  "courses.dishes.ingredients",
  "images",
  "menu_experience_prices",
] as const

export type MenuCourseInput = {
  name: string
  dishes: Array<{
    name: string
    description?: string | null
    ingredients: Array<{ name: string; optional?: boolean | null }>
  }>
}

export type MenuContentInput = {
  name?: string
  status?: MenuStatus
  /** The complete list: it replaces the menu's courses, dishes and ingredients. Omitted: they are kept. */
  courses?: MenuCourseInput[]
  /** The complete ordered list: it replaces the menu's images. Omitted: they are kept. */
  images?: string[]
  thumbnail?: string | null
  image_files?: { url: string; file_id?: string }[]
}

export type MenuPriceInput = { experience_type_id: string; price_per_person: number }

/**
 * Every write that touches more than one row is one transaction of this module (`@InjectTransactionManager`): an
 * edit that fails part way leaves the menu exactly as it was. Callers never assemble a menu from single writes.
 */
class MenuModuleService extends MedusaService({
  Menu,
  Course,
  Dish,
  Ingredient,
  MenuImage,
  MenuExperiencePrice,
}){
  /** Creates a menu with its courses and images, or nothing. */
  @InjectTransactionManager()
  async createMenuWithContent(
    input: MenuContentInput & { name: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ) {
    const menu = await this.createMenus(
      { name: input.name, status: input.status ?? DEFAULT_MENU_STATUS, thumbnail: input.thumbnail ?? null },
      sharedContext
    )
    await this.createCourses_(menu.id, input.courses ?? [], sharedContext)
    if (input.images?.length) await this.replaceMenuImages(menu.id, input.images, imageOptions(input), sharedContext)
    return this.retrieveMenu(menu.id, { relations: [...MENU_FULL_RELATIONS] }, sharedContext)
  }

  /** Saves an edit of a menu: all of it, or none of it. Parts that are not in `input` are kept. */
  @InjectTransactionManager()
  async updateMenuWithContent(
    id: string,
    input: MenuContentInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ) {
    await this.updateMenus(
      {
        id,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.thumbnail !== undefined ? { thumbnail: input.thumbnail } : {}),
      },
      sharedContext
    )
    if (input.courses !== undefined) {
      const existing = await this.listCourses({ menu_id: id }, { select: ["id"] }, sharedContext)
      // cascades to the courses' dishes and ingredients
      if (existing.length) await this.deleteCourses(existing.map((course) => course.id), sharedContext)
      await this.createCourses_(id, input.courses, sharedContext)
    }
    if (input.images !== undefined) await this.replaceMenuImages(id, input.images, imageOptions(input), sharedContext)
    return this.retrieveMenu(id, { relations: [...MENU_FULL_RELATIONS] }, sharedContext)
  }

  /** One at a time: ids are generated in order, and the order of the ids is the order of the courses and dishes. */
  private async createCourses_(menuId: string, courses: MenuCourseInput[], sharedContext: Context<EntityManager>) {
    for (const course of courses) {
      const created = await this.createCourses({ name: course.name, menu_id: menuId }, sharedContext)
      for (const dish of course.dishes) {
        const createdDish = await this.createDishes(
          { name: dish.name, description: dish.description || null, course_id: created.id },
          sharedContext
        )
        for (const ingredient of dish.ingredients) {
          await this.createIngredients(
            { name: ingredient.name, optional: ingredient.optional ?? false, dish_id: createdDish.id },
            sharedContext
          )
        }
      }
    }
  }

  /**
   * Saves a menu's price list and whether it takes requests without a listed price, together. `prices` is the
   * complete list: an experience that is not in it has no price on this menu afterwards.
   */
  @InjectTransactionManager()
  async saveMenuPricing(
    menuId: string,
    input: { prices: MenuPriceInput[]; allow_tbd_pricing: boolean },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ) {
    if (!input.allow_tbd_pricing && !input.prices.some((price) => price.price_per_person > 0)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        'Add a per-person price for at least one experience, or enable "allow requests without listed prices" to save.',
        "MENU_PRICING_REQUIRES_PRICE_OR_TBD"
      )
    }
    if (new Set(input.prices.map((price) => price.experience_type_id)).size !== input.prices.length) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "An experience can have only one price on a menu.")
    }
    await this.updateMenus({ id: menuId, allow_tbd_pricing: input.allow_tbd_pricing }, sharedContext)
    const existing = await this.listMenuExperiencePrices({ menu_id: menuId }, {}, sharedContext)
    const kept = new Map(existing.map((price) => [price.experience_type_id, price.id]))
    const incoming = new Set(input.prices.map((price) => price.experience_type_id))
    const removed = existing.filter((price) => !incoming.has(price.experience_type_id))
    if (removed.length) await this.deleteMenuExperiencePrices(removed.map((price) => price.id), sharedContext)
    for (const { experience_type_id, price_per_person } of input.prices) {
      const id = kept.get(experience_type_id)
      if (id) await this.updateMenuExperiencePrices({ id, price_per_person }, sharedContext)
      else await this.createMenuExperiencePrices({ menu_id: menuId, experience_type_id, price_per_person }, sharedContext)
    }
    return this.listMenuExperiencePrices({ menu_id: menuId }, { order: { created_at: "ASC" } }, sharedContext)
  }

  /**
   * Duplicates an existing menu and its nested content (courses, dishes,
   * ingredients, images, prices) into a new draft menu. The duplicate always
   * starts in {@link DEFAULT_MENU_STATUS} so it is hidden from the storefront
   * until intentionally activated.
   */
  @InjectTransactionManager()
  async duplicateMenu(menuId: string, name?: string, @MedusaContext() sharedContext: Context<EntityManager> = {}) {
    const source = await this.retrieveMenu(menuId, { relations: [...MENU_FULL_RELATIONS] }, sharedContext)
    const duplicated = await this.createMenus(
      {
        name: name?.trim() || `${source.name} (Copy)`,
        status: DEFAULT_MENU_STATUS,
        allow_tbd_pricing: Boolean(source.allow_tbd_pricing),
        thumbnail: source.thumbnail ?? null,
      },
      sharedContext
    )
    await this.createCourses_(duplicated.id, (source.courses ?? []) as MenuCourseInput[], sharedContext)
    if (source.images?.length) {
      await this.createMenuImages(
        source.images.map((image) => ({
          menu_id: duplicated.id,
          url: image.url,
          rank: image.rank,
          metadata: image.metadata as any,
        })),
        sharedContext
      )
    }
    if (source.menu_experience_prices?.length) {
      await this.createMenuExperiencePrices(
        source.menu_experience_prices.map((price) => ({
          menu_id: duplicated.id,
          experience_type_id: price.experience_type_id,
          price_per_person: price.price_per_person,
        })),
        sharedContext
      )
    }
    return this.retrieveMenu(duplicated.id, { relations: [...MENU_FULL_RELATIONS] }, sharedContext)
  }

  /** Replaces a menu's images, in order. An image that stays keeps its stored file reference. */
  @InjectTransactionManager()
  async replaceMenuImages(
    menuId: string,
    urls: string[],
    opts?: { thumbnail?: string | null; fileMap?: Record<string, string | undefined> },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<void> {
    const existing = await this.listMenuImages({ menu_id: menuId }, {}, sharedContext)
    const metadata = new Map(existing.map((image) => [image.url, image.metadata]))
    if (existing.length) await this.deleteMenuImages(existing.map((image) => image.id), sharedContext)
    if (urls.length) {
      await this.createMenuImages(
        urls.map((url, rank) => ({
          menu_id: menuId,
          url,
          rank,
          metadata: (opts?.fileMap?.[url] ? { file_id: opts.fileMap[url] } : metadata.get(url) ?? null) as any,
        })),
        sharedContext
      )
    }
    const thumbnail = opts?.thumbnail === undefined ? urls[0] ?? null : opts.thumbnail
    await this.updateMenus({ id: menuId, thumbnail }, sharedContext)
  }

  async deleteMenuImage(menuId: string, imageId: string): Promise<void> {
    const image = await this.retrieveMenuImage(imageId)
    if (!image || image.menu_id !== menuId) {
      throw new Error("Menu image not found or does not belong to menu")
    }
    await this.deleteMenuImages(imageId)
  }
}

function imageOptions(input: MenuContentInput) {
  return {
    thumbnail: input.thumbnail,
    fileMap: Object.fromEntries((input.image_files ?? []).map((file) => [file.url, file.file_id])),
  }
}

export default MenuModuleService
