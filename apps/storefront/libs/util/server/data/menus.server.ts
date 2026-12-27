import type { PriceDisplay } from '@libs/util/menu-pricing';
import { medusaFetch } from '../medusa-transport.server';

export interface StoreIngredientDTO {
  id: string;
  name: string;
  optional?: boolean;
}

export interface StoreDishDTO {
  id: string;
  name: string;
  description?: string;
  ingredients: StoreIngredientDTO[];
}

export interface StoreCourseDTO {
  id: string;
  name: string;
  dishes: StoreDishDTO[];
}

export interface StoreMenuExperiencePriceDTO {
  id: string;
  menu_id: string;
  experience_type_id: string;
  price_per_person: number;
  created_at: string;
  updated_at: string;
}

export interface StoreMenuDTO {
  id: string;
  name: string;
  courses: StoreCourseDTO[];
  images?: { id: string; url: string; rank: number }[];
  menu_experience_prices?: StoreMenuExperiencePriceDTO[];
  thumbnail?: string | null;
  allow_tbd_pricing?: boolean;
  /** Added by the storefront's loaders, which know the experiences on offer. */
  starting_price?: PriceDisplay;
  created_at: string;
  updated_at: string;
}

export interface StoreMenusResponse {
  menus: StoreMenuDTO[];
  count: number;
  offset: number;
  limit: number;
}

export interface StoreMenuResponse {
  menu: StoreMenuDTO;
}

// Fetch all available menus with optional search and pagination
/** `context`: the loader's context (the request's Medusa transport on Workers). */
export const fetchMenus = async (
  context: unknown,
  {
    limit = 20,
    offset = 0,
    q,
  }: {
    limit?: number;
    offset?: number;
    q?: string;
  } = {},
): Promise<StoreMenusResponse> => {
  const params = new URLSearchParams();
  params.append('limit', limit.toString());
  params.append('offset', offset.toString());
  if (q) params.append('q', q);

  const response = await medusaFetch(context, `/store/menus?${params}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch menus: ${response.statusText}`);
  }

  return response.json();
};

// Fetch a specific menu by ID with full details
export const fetchMenuById = async (context: unknown, id: string): Promise<StoreMenuResponse> => {
  const response = await medusaFetch(context, `/store/menus/${id}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  });

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(`Menu not found: ${id}`);
    }
    throw new Error(`Failed to fetch menu: ${response.statusText}`);
  }

  return response.json();
};

// Get featured menus (first 6 menus for homepage)
export const getFeaturedMenus = async (context: unknown): Promise<StoreMenuDTO[]> => {
  const response = await fetchMenus(context, { limit: 6, offset: 0 });
  return response.menus;
}; 