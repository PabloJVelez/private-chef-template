/**
 * The shape of one chef's configuration file (cf-medusa apps/chef-api/chefs/*.json), checked in full before
 * provisioning writes anything. Unknown keys are errors, so a misspelled setting is reported instead of ignored.
 *
 * No secrets belong in it: it describes what a visitor can see, plus the chef's hours and prices.
 */
import { z } from "@medusajs/framework/zod"
import { availabilitySettingsSchema } from "../availability/slots"

const text = (max = 200) => z.string().trim().min(1).max(max)
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single dashes")
/** An image the storefront build already has (`/assets/...`) or an https URL. */
const image = z.string().max(2000).regex(/^(\/(?!\/)|https:\/\/)[^\s"'()\\]+$/, "Use a /path or an https:// URL")

export const chefProfileSchema = z.strictObject({
  name: text(),
  display_name: text(),
  tagline: text(),
  location: text(),
  service_area: text(1000).optional(),
  bio: z.strictObject({ short: text(500), long: z.array(text(3000)).min(1).max(10) }),
  hero: z.strictObject({ description: text(500), image_url: image.optional(), image_alt: text().optional() }),
  portrait_url: image.optional(),
  highlights: z.array(text(80)).max(12).default([]),
  seo: z.strictObject({ title: text().optional(), description: text(500).optional(), keywords: z.array(text(80)).max(20).optional() }).default({}),
  contact: z.strictObject({ email: z.email().optional(), phone: text(40).optional(), response_time: text(60).optional() }).default({}),
})
export type ChefProfile = z.infer<typeof chefProfileSchema>

const experienceSchema = z.strictObject({
  slug,
  name: text(),
  description: text(2000),
  short_description: text(500).optional(),
  image_url: image.optional(),
  highlights: z.array(text()).max(12).optional(),
  ideal_for: text(500).optional(),
  duration_minutes: z.number().int().min(15).max(1440),
  duration_display: text(60).optional(),
  time_slot_interval_minutes: z.number().int().min(5).max(240).default(30),
  preparation_minutes: z.number().int().min(0).max(1440).default(0),
  travel_minutes: z.number().int().min(0).max(1440).default(0),
  cleanup_minutes: z.number().int().min(0).max(1440).default(0),
  min_party_size: z.number().int().min(1).max(50),
  max_party_size: z.number().int().min(1).max(50),
  is_featured: z.boolean().default(false),
})

const menuSchema = z.strictObject({
  name: text(),
  product_handle: slug,
  image_url: image.optional(),
  courses: z
    .array(z.strictObject({ name: text(), dishes: z.array(z.union([text(), z.strictObject({ name: text(), description: text(1000).optional() })])).min(1) }))
    .min(1),
  /** Experience slug to price per person, in cents. An experience left out is "Pricing to be confirmed". */
  prices: z.record(slug, z.number().int().positive("Leave an unpriced experience out instead of using 0")).default({}),
})

const unique = (ctx: z.RefinementCtx, path: (string | number)[], values: string[], what: string) => {
  const seen = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) ctx.addIssue({ code: "custom", path, message: `${what} "${value}" is used twice` })
    seen.add(value)
  }
}

export const chefConfigSchema = z
  .strictObject({
    $schema: z.string().optional(),
    /** The store's TENANT_ID. Provisioning refuses a store with another one. */
    slug,
    /** Where this chef's Workers run. Read by the operator commands, not stored. */
    deployment: z.unknown().optional(),
    store: z.strictObject({
      name: text(),
      sales_channel: text(),
      publishable_key_title: text(),
      region: z.strictObject({
        name: text(),
        // the storefront and the chef's Admin pages show prices in dollars
        currency_code: z.literal("usd"),
        countries: z.array(z.string().regex(/^[a-z]{2}$/)).min(1),
      }),
    }),
    profile: chefProfileSchema,
    experiences: z.array(experienceSchema).min(1),
    menus: z.array(menuSchema).min(1),
    availability: z.strictObject({
      timezone: z.string(),
      weekly: z.record(z.string(), z.unknown()),
      overrides: z.record(z.string(), z.unknown()).default({}),
      /** `experiences`: the slugs the rule applies to; left out, it applies to all of them. */
      notice_rules: z.array(z.strictObject({ days: z.number().int().min(1), experiences: z.array(slug).min(1).optional() })).default([]),
    }),
  })
  .superRefine((config, ctx) => {
    unique(ctx, ["experiences"], config.experiences.map((e) => e.slug), "Experience slug")
    unique(ctx, ["menus"], config.menus.map((m) => m.name), "Menu name")
    unique(ctx, ["menus"], config.menus.map((m) => m.product_handle), "Product handle")
    const slugs = new Set(config.experiences.map((e) => e.slug))
    const known = (value: string, path: (string | number)[]) => {
      if (!slugs.has(value)) ctx.addIssue({ code: "custom", path, message: `No experience has the slug "${value}"` })
    }
    config.experiences.forEach((e, i) => {
      if (e.min_party_size > e.max_party_size) ctx.addIssue({ code: "custom", path: ["experiences", i, "max_party_size"], message: "Must be at least min_party_size" })
    })
    config.menus.forEach((menu, i) => {
      Object.keys(menu.prices).forEach((s) => known(s, ["menus", i, "prices", s]))
      unique(ctx, ["menus", i, "courses"], menu.courses.map((c) => c.name), "Course")
      menu.courses.forEach((c, j) => unique(ctx, ["menus", i, "courses", j, "dishes"], c.dishes.map((d) => (typeof d === "string" ? d : d.name)), "Dish"))
    })
    config.availability.notice_rules.forEach((rule, i) => rule.experiences?.forEach((s) => known(s, ["availability", "notice_rules", i, "experiences"])))
    // the availability module's own rules (time zone, working windows, dates), before anything is written
    const schedule = availabilitySettingsSchema.safeParse(toSchedule(config.availability, (s) => s))
    if (!schedule.success) for (const issue of schedule.error.issues) ctx.addIssue({ code: "custom", path: ["availability", ...(issue.path as (string | number)[])], message: issue.message })
  })
export type ChefConfig = z.infer<typeof chefConfigSchema>

/** The availability module's settings; notice rules name experiences by id there, by slug in the file. */
export function toSchedule(
  availability: { timezone: string; weekly: unknown; overrides: unknown; notice_rules: { days: number; experiences?: string[] }[] },
  experienceId: (slug: string) => string
) {
  return {
    timezone: availability.timezone,
    weekly: availability.weekly,
    overrides: availability.overrides,
    google_mode: "internal_only" as const,
    notice_rules: availability.notice_rules.map((rule) => ({
      enabled: true,
      days: rule.days,
      scope: rule.experiences ? ("selected" as const) : ("all" as const),
      experience_ids: (rule.experiences ?? []).map(experienceId),
    })),
  }
}

/** `path: message` for each problem. */
export function parseChefConfig(input: unknown): { config: ChefConfig } | { errors: string[] } {
  const parsed = chefConfigSchema.safeParse(input)
  if (parsed.success) return { config: parsed.data }
  return { errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "(file)"}: ${issue.message}`) }
}
