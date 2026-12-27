import { defineRouteConfig } from '@medusajs/admin-sdk';
import { Container, Heading, FocusModal, toast, Button } from '@medusajs/ui';
import { ChefEventCalendar } from './components/chef-event-calendar';
import { ChefEventForm } from './components/chef-event-form';
import { useAdminCreateChefEventMutation } from '../../hooks/chef-events';
import { useState } from 'react';
import type { AdminCreateChefEventDTO } from '../../sdk/admin-chef-events';

const ChefEventsPage = () => {
  const [showCreateModal, setShowCreateModal] = useState(false);
  const createChefEvent = useAdminCreateChefEventMutation();

  const handleCreateChefEvent = async (data: AdminCreateChefEventDTO) => {
    try {
      await createChefEvent.mutateAsync(data);
      setShowCreateModal(false);
      toast.success('Chef Event Created', {
        description: `The pending request was recorded. It does not reserve the time.${data.acknowledgeGuest ? ' The guest will be emailed an acknowledgment.' : ''}`,
        duration: 3000,
      });
    } catch (error) {
      console.error('Error creating chef event:', error);
      toast.error('Creation Failed', {
        description: error instanceof Error ? error.message : 'There was an error creating the chef event. Please try again.',
        duration: 5000,
      });
      if (error instanceof Error && 'status' in error && error.status === 409) return 'conflict' as const;
    }
  };

  return (
    <>
      <Container className="divide-y p-0">
        <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <Heading level="h1">Chef Events</Heading>
          <Button className="w-full shrink-0 sm:w-auto" onClick={() => setShowCreateModal(true)}>
            Create
          </Button>
        </div>

        <ChefEventCalendar />

        {showCreateModal && (
          <FocusModal open onOpenChange={setShowCreateModal}>
            <FocusModal.Content className="z-50 max-h-[90dvh]">
              <FocusModal.Header>
                <FocusModal.Title>Create Chef Event</FocusModal.Title>
              </FocusModal.Header>
              <FocusModal.Body className="max-h-[min(80dvh,720px)] overflow-y-auto p-6">
                <ChefEventForm
                  onSubmit={handleCreateChefEvent}
                  isLoading={createChefEvent.isPending}
                  onCancel={() => setShowCreateModal(false)}
                />
              </FocusModal.Body>
            </FocusModal.Content>
          </FocusModal>
        )}
      </Container>
    </>
  );
};

export const config = defineRouteConfig({
  label: 'Chef Events',
});

export const handle = {
  breadcrumb: () => 'Chef Events',
};

export default ChefEventsPage;
