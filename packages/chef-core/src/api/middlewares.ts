import {
  defineMiddlewares,
  type MedusaNextFunction,
  type MedusaRequest,
  type MedusaResponse,
} from '@medusajs/framework/http';

/** Workflows that write a chef event. Their only callers are the storefront's and Admin's request routes. */
const EVENT_WRITING_WORKFLOWS = ['create-chef-event-workflow'];

export default defineMiddlewares({
  routes: [
    {
      // Medusa's own Admin route can run any workflow by id: without this, Admin could write events past
      // the request route's checks. Compared with the decoded parameter.
      matcher: '/admin/workflows-executions/:workflow_id/*',
      methods: ['POST'],
      middlewares: [
        (req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) => {
          if (!EVENT_WRITING_WORKFLOWS.includes(req.params.workflow_id)) return next();
          res.status(403).json({ type: 'not_allowed', message: 'Create event requests with POST /admin/chef-events.' });
        },
      ],
    },
  ],
});
