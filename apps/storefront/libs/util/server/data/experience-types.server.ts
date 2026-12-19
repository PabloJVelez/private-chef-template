import type { PriceDisplay } from '@libs/util/menu-pricing';
import { isMedusaTransportError, medusaFetch } from '../medusa-transport.server';

export interface StoreExperienceTypeDTO {
  id: string;
  name: string;
  slug: string;
  description: string;
  short_description?: string | null;
  icon?: string | null;
  image_url?: string | null;
  highlights?: string[] | null;
  ideal_for?: string | null;
  pricing_type: 'per_person' | 'per_item' | 'product_based';
  price_per_unit?: number | null;
  preparation_minutes?: number;
  travel_minutes?: number;
  cleanup_minutes?: number;
  duration_minutes?: number | null;
  duration_display?: string | null;
  is_product_based: boolean;
  location_type: 'customer' | 'fixed';
  fixed_location_address?: string | null;
  requires_advance_notice: boolean;
  advance_notice_days: number;
  min_party_size: number;
  max_party_size?: number | null;
  is_active: boolean;
  /** Added by the storefront's loaders: the lowest price over the menus on offer. */
  starting_price?: PriceDisplay;
  is_featured: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface StoreExperienceTypesResponse {
  experience_types: StoreExperienceTypeDTO[];
  /** The list could not be read: an empty list here does not mean the chef offers nothing. */
  failed?: boolean;
}

export async function fetchExperienceTypes(context: unknown): Promise<StoreExperienceTypesResponse> {
  try {
    const response = await medusaFetch(context, `/store/experience-types`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!response.ok) {
      console.error(`Failed to fetch experience types: ${response.status}`);
      return { experience_types: [], failed: true };
    }

    return await response.json();
  } catch (error) {
    // a misconfigured storefront is never shown as "no experiences"
    if (isMedusaTransportError(error)) throw error;
    console.error('Error fetching experience types:', error);
    return { experience_types: [], failed: true };
  }
}

export async function retrieveExperienceTypeBySlug(context: unknown, slug: string): Promise<StoreExperienceTypeDTO | null> {
  try {
    const response = await medusaFetch(context, `/store/experience-types/${slug}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!response.ok) return null;

    const data: { experience_type: StoreExperienceTypeDTO } = await response.json();
    return data.experience_type;
  } catch (error) {
    if (isMedusaTransportError(error)) throw error;
    console.error(`Error fetching experience type by slug "${slug}":`, error);
    return null;
  }
}
