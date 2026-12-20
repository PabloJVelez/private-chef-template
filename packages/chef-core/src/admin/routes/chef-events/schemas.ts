/** Display options from apps/medusa/src/admin/routes/chef-events/schemas.ts; its form schemas come with event writes. */
export const eventTypeOptions = [
  { value: 'cooking_class', label: 'Cooking Class' },
  { value: 'plated_dinner', label: 'Plated Dinner' },
  { value: 'buffet_style', label: 'Buffet Style' }
]

export const locationTypeOptions = [
  { value: 'customer_location', label: 'Customer Location' },
  { value: 'chef_location', label: 'Chef Location' }
]

export const statusOptions = [
  { value: 'pending', label: 'Pending' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'completed', label: 'Completed' }
]

export const STATUS_COLORS = { pending: 'orange', confirmed: 'green', cancelled: 'red', completed: 'grey' } as const
