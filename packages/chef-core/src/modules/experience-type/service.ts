import type { Context } from '@medusajs/framework/types';
import type { EntityManager } from '@medusajs/framework/mikro-orm/knex';
import { InjectTransactionManager, MedusaContext, MedusaService } from '@medusajs/framework/utils';
import ExperienceType from './models/experience-type';

class ExperienceTypeModuleService extends MedusaService({
  ExperienceType,
}) {
  async listActiveExperienceTypes() {
    return this.listExperienceTypes(
      { is_active: true },
      {
        order: { sort_order: 'ASC' },
      },
    );
  }

  async getBySlug(slug: string) {
    const [result] = await this.listExperienceTypes({ slug, is_active: true });
    return result || null;
  }

  /**
   * Deletes an experience softly, in place of the template's hard delete: when the row goes away, the database's
   * foreign key sets `chef_event.experience_type_id` to null, which would silently change a request made between
   * the caller's check and the delete. The slug is given up, so a new experience can use it (it is unique across
   * deleted rows too).
   */
  @InjectTransactionManager()
  async retireExperienceType(id: string, @MedusaContext() sharedContext: Context<EntityManager> = {}) {
    const { slug } = await this.retrieveExperienceType(id, { select: ['id', 'slug'] }, sharedContext);
    await this.updateExperienceTypes({ id, slug: `${slug}-deleted-${id}` }, sharedContext);
    await this.softDeleteExperienceTypes([id], {}, sharedContext);
  }
}

export default ExperienceTypeModuleService;
