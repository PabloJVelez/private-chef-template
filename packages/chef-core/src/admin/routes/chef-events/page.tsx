import { defineRouteConfig } from '@medusajs/admin-sdk';
import { Container, Heading } from '@medusajs/ui';
import { ChefEventCalendar } from './components/chef-event-calendar';

/** Read-only: the template's Create button and form come back with the Admin event write routes. */
const ChefEventsPage = () => {
  return (
    <Container className="divide-y p-0">
      <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <Heading level="h1">Chef Events</Heading>
      </div>

      <ChefEventCalendar />
    </Container>
  );
};

export const config = defineRouteConfig({
  label: 'Chef Events',
});

export const handle = {
  breadcrumb: () => 'Chef Events',
};

export default ChefEventsPage;
