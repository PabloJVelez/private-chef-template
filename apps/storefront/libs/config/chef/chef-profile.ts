import type { ChefConfig } from './chef-config';

/** `GET /store/chef-profile` (packages/chef-core, written by provisioning): this store's own chef. */
export interface StoreChefProfile {
  name: string;
  display_name: string;
  tagline: string;
  location: string;
  service_area?: string;
  bio: { short: string; long: string[] };
  hero: { description: string; image_url?: string; image_alt?: string };
  portrait_url?: string;
  highlights?: string[];
  seo?: { title?: string; description?: string; keywords?: string[] };
  contact?: { email?: string; phone?: string; response_time?: string };
}

/** Pictures of food or a kitchen, no person: used when a chef has not supplied their own. */
const DEFAULT_IMAGES = {
  portrait: '/assets/images/chef_experience.jpg',
  hero: '/assets/images/chef_scallops_home.jpg',
  heroAlt: 'A plated dish',
};

/**
 * The storefront's content for a store's profile. Without one (`null`), neutral copy under `name`: never the demo
 * chef's name, biography or location.
 */
export function chefConfigFromProfile(profile: StoreChefProfile | null, name = 'Private Chef'): ChefConfig {
  const p: StoreChefProfile = profile ?? {
    name,
    display_name: name,
    tagline: 'Private chef',
    location: '',
    bio: { short: 'Private dinners and culinary experiences in your own kitchen.', long: ['Private dinners and culinary experiences in your own kitchen.'] },
    hero: { description: 'Browse the menus and request a date.' },
  };
  return {
    demo: false,
    name: p.name,
    displayName: p.display_name,
    tagline: p.tagline,
    location: p.location,
    serviceArea: p.service_area,
    portrait: p.portrait_url ?? DEFAULT_IMAGES.portrait,
    bio: { short: p.bio.short, long: p.bio.long, subtitle: p.location },
    credentials: { yearsExperience: '', specialization: '', highlights: p.highlights ?? [] },
    hero: {
      tagline: p.tagline,
      description: p.hero.description,
      imageUrl: p.hero.image_url ?? DEFAULT_IMAGES.hero,
      imageAlt: p.hero.image_alt ?? (p.hero.image_url ? p.display_name : DEFAULT_IMAGES.heroAlt),
    },
    seo: {
      title: p.seo?.title ?? [p.display_name, p.location].filter(Boolean).join(' | '),
      description: p.seo?.description ?? p.bio.short,
      keywords: p.seo?.keywords ?? [],
    },
    contact: {
      email: p.contact?.email ?? '',
      phone: p.contact?.phone ?? '',
      responseTime: p.contact?.response_time ?? '24-48 hours',
    },
  };
}
