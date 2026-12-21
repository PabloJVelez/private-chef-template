import { isMedusaTransportError, medusaFetch } from '../medusa-transport.server';
import type { MarketingAttributionPayload } from '@libs/util/attribution';

export interface StoreChefEventDTO {
  id: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'completed';
  requestedDate: string;
  requestedTime: string;
  partySize: number;
  eventType: string;
  templateProductId?: string;
  locationType: 'customer_location' | 'chef_location';
  locationAddress: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  notes?: string;
  totalPrice: number;
  specialRequirements?: string;
  additionalCharges?: Array<{
    id: string;
    name: string;
    amount: number;
    status: 'pending' | 'paid' | 'void';
  }>;
  paymentSummary?: {
    minimumInitialTicketQuantity: number;
    minimumTicketsRequiredWithPendingCharges?: boolean;
    pendingCharges: Array<{
      id: string;
      name: string;
      amount: number;
    }>;
    pendingChargesTotal: number;
    dueNowMinimumTotal: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface StoreCreateChefEventDTO {
  slotStart: string;
  requestedDate: string;
  requestedTime: string;
  partySize: number;
  eventType: string;
  experience_type_id?: string;
  templateProductId?: string;
  locationType: 'customer_location' | 'chef_location';
  locationAddress: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  notes?: string;
  specialRequirements?: string;
  attribution?: MarketingAttributionPayload;
  /** One request per key: the API answers a copy of a submission with the request the first copy created */
  submission_key?: string;
}

/** The menu or experience is no longer offered. */
export class ChefEventSelectionError extends Error {}

/** The submission key was already used for a different request (the API's 409). */
export class ChefEventSubmissionConflictError extends Error {
  override name = 'ChefEventSubmissionConflictError';
  /** The request was received and the chef changed it since: another submission would duplicate it. */
  constructor(message: string, readonly updatedSince = false) {
    super(message);
  }
}

export interface StoreChefEventResponse {
  chefEvent: StoreChefEventDTO;
  message: string;
}

export interface ChefEventError {
  message: string;
  errors?: Array<{
    code: string;
    path: string[];
    message: string;
  }>;
}

// Import pricing structure from shared constants
import { PRICING_STRUCTURE } from '@libs/constants/pricing';
export { PRICING_STRUCTURE };

// Calculate total price for an event
export const calculateEventPrice = (eventType: string, partySize: number): number => {
  const key = eventType.replace(/-/g, '_');
  const per =
    key in PRICING_STRUCTURE
      ? PRICING_STRUCTURE[key as keyof typeof PRICING_STRUCTURE]
      : PRICING_STRUCTURE.plated_dinner;
  return per * partySize;
};

// Create a chef event request
export const createChefEventRequest = async (
  context: unknown,
  data: StoreCreateChefEventDTO,
): Promise<StoreChefEventResponse> => {
  try {
    const response = await medusaFetch(context, `/store/chef-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });

    const responseData = await response.json();

    if (!response.ok) {
      // Handle validation errors
      if (response.status === 400 && responseData.errors) {
        const error: ChefEventError = {
          message: responseData.message || 'Validation error',
          errors: responseData.errors,
        };
        throw error;
      }

      if (response.status === 400 &&
          (responseData.code === 'menu_option_unavailable' || responseData.code === 'party_size_unavailable')) {
        throw new ChefEventSelectionError(responseData.message);
      }
      // The time was taken (usually by a request the chef accepted) after the guest chose it
      if (response.status === 400 && responseData.code === 'time_unavailable') {
        throw new ChefEventSelectionError('That time is no longer available. Return to Schedule, choose an available time and try again.');
      }
      if (response.status === 409) {
        throw new ChefEventSubmissionConflictError(responseData.message || 'Submission conflict', responseData.code === 'request_updated_since');
      }

      // Handle other errors
      throw new Error(responseData.message || `HTTP ${response.status}: ${response.statusText}`);
    }

    return responseData;
  } catch (error) {
    // Re-throw ChefEventError and storefront configuration errors as-is
    if (error && typeof error === 'object' && 'errors' in error) {
      throw error;
    }
    if (isMedusaTransportError(error)) throw error;
    if (error instanceof ChefEventSelectionError || error instanceof ChefEventSubmissionConflictError) throw error;

    // Wrap other errors
    throw new Error(
      error instanceof Error
        ? `Failed to create chef event request: ${error.message}`
        : 'Failed to create chef event request: Unknown error',
    );
  }
};

// Validate event request data before submission
export const validateEventRequest = (data: StoreCreateChefEventDTO): string[] => {
  const errors: string[] = [];

  if (!data.firstName?.trim()) {
    errors.push('First name is required');
  }

  if (!data.lastName?.trim()) {
    errors.push('Last name is required');
  }

  if (!data.email?.trim()) {
    errors.push('Email is required');
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    errors.push('Invalid email format');
  }

  if (!data.requestedDate) {
    errors.push('Event date is required');
  } else {
    const eventDate = new Date(data.requestedDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (eventDate < today) {
      errors.push('Event date cannot be in the past');
    }
  }

  if (!data.requestedTime?.match(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/)) {
    errors.push('Invalid time format (use HH:MM)');
  }

  if (!data.partySize || data.partySize < 2) {
    errors.push('Minimum party size is 2');
  } else if (data.partySize > 50) {
    errors.push('Maximum party size is 50');
  }

  if (!data.eventType) {
    errors.push('Event type is required');
  }

  if (!data.locationType) {
    errors.push('Location type is required');
  }

  if (!data.locationAddress?.trim() || data.locationAddress.length < 10) {
    errors.push('Address must be at least 10 characters');
  }

  return errors;
};
