import { Admin, Client } from '@medusajs/js-sdk';
import { AdminChefEventsResource } from './admin-chef-events';
import { AdminChefWorkspaceResource } from './admin-chef-workspace';
import { AdminExperienceTypesResource } from './admin-experience-types';
import { AdminMenusResource } from './admin-menus';
import { AdminUploadsResource } from './admin-uploads';

/** The parts of the template's Admin SDK (apps/medusa/src/sdk) whose routes chef-core has. Same-origin, by session. */
class ExtendedAdminSDK extends Admin {
  public menus: AdminMenusResource;
  public chefEvents: AdminChefEventsResource;
  public chefWorkspace: AdminChefWorkspaceResource;
  public uploads: AdminUploadsResource;
  public experienceTypes: AdminExperienceTypesResource;

  constructor(client: Client) {
    super(client);
    this.menus = new AdminMenusResource(client);
    this.chefEvents = new AdminChefEventsResource(client);
    this.chefWorkspace = new AdminChefWorkspaceResource(client);
    this.uploads = new AdminUploadsResource(client);
    this.experienceTypes = new AdminExperienceTypesResource(client);
  }
}

export const sdk = {
  admin: new ExtendedAdminSDK(new Client({ baseUrl: window.location.origin, auth: { type: 'session' } })),
};
