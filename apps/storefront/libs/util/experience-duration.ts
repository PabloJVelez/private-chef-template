import type { StoreExperienceTypeDTO } from '@libs/util/server/data/experience-types.server';

/** The chef's own wording, or the experience's configured length (`2 hours`, `1.5 hours`, `45 minutes`). */
export function experienceDuration(t: Pick<StoreExperienceTypeDTO, 'duration_display' | 'duration_minutes'>): string {
  if (t.duration_display) return t.duration_display;
  const minutes = Number(t.duration_minutes);
  if (!(minutes > 0)) return '';
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.round((minutes / 60) * 100) / 100;
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}
