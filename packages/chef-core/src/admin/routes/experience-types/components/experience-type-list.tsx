import { useAdminDeleteExperienceTypeMutation, useAdminListExperienceTypes } from '../../../hooks/experience-types';
import { DataTable, createDataTableColumnHelper, useDataTable, Button, Badge, toast } from '@medusajs/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AdminExperienceTypeDTO } from '../../../sdk/admin-experience-types';

const columnHelper = createDataTableColumnHelper<AdminExperienceTypeDTO>();

interface ExperienceTypeListProps {
  onCreate: () => void;
}

export const ExperienceTypeList = ({ onCreate }: ExperienceTypeListProps) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState({ limit: 20, offset: 0, q: '' });
  // The API returns the whole catalog: the search and the pages are cut here
  const { data, isLoading } = useAdminListExperienceTypes();
  const term = query.q.trim().toLowerCase();
  const matching = (data?.experience_types ?? []).filter((experience) =>
    [experience.name, experience.slug].some((text) => text.toLowerCase().includes(term)),
  );
  const deleteExperienceType = useAdminDeleteExperienceTypeMutation();

  const columns = [
    columnHelper.accessor('name', {
      header: 'Name',
      cell: ({ row }) => (
        <button
          type="button"
          onClick={() => navigate(`/experience-types/${row.original.id}`)}
          className="hover:underline text-blue-600 text-left"
        >
          {row.original.name}
        </button>
      ),
    }),
    columnHelper.accessor('slug', {
      header: 'Slug',
      cell: ({ row }) => row.original.slug,
    }),
    columnHelper.accessor('location_type', {
      header: 'Location',
      cell: ({ row }) => (row.original.location_type === 'customer' ? 'Customer' : 'Fixed'),
    }),
    columnHelper.accessor('is_active', {
      header: 'Status',
      cell: ({ row }) => (
        <Badge color={row.original.is_active ? 'green' : 'red'}>{row.original.is_active ? 'Active' : 'Inactive'}</Badge>
      ),
    }),
    columnHelper.accessor('is_featured', {
      header: 'Featured',
      cell: ({ row }) => (row.original.is_featured ? <Badge color="blue">Featured</Badge> : <span>-</span>),
    }),
    columnHelper.accessor('sort_order', {
      header: 'Sort',
      cell: ({ row }) => row.original.sort_order ?? 0,
    }),
    columnHelper.action({
      actions: ({ row }) => [
        {
          label: 'Edit',
          onClick: () => navigate(`/experience-types/${row.original.id}`),
        },
        {
          label: 'Delete',
          onClick: () => {
            if (confirm(`Delete "${row.original.name}"? This cannot be undone.`)) {
              deleteExperienceType.mutate(row.original.id, {
                onSuccess: () => {
                  toast.success('Experience type deleted', {
                    description: `"${row.original.name}" was deleted.`,
                    duration: 3000,
                  });
                },
                onError: (error) => {
                  console.error('Error deleting experience type:', error);
                  toast.error('Delete failed', {
                    description: error instanceof Error && error.message ? error.message : 'Could not delete experience type. Please try again.',
                    duration: 5000,
                  });
                },
              });
            }
          },
        },
      ],
    }),
  ];

  const table = useDataTable({
    columns,
    data: matching.slice(query.offset, query.offset + query.limit),
    getRowId: (row) => row.id,
    rowCount: matching.length,
    isLoading,
    search: {
      state: query.q,
      onSearchChange: (q) => setQuery({ ...query, q, offset: 0 }),
    },
    pagination: {
      state: {
        pageIndex: Math.floor(query.offset / query.limit),
        pageSize: query.limit,
      },
      onPaginationChange: (pagination) => {
        setQuery({
          ...query,
          offset: pagination.pageIndex * pagination.pageSize,
          limit: pagination.pageSize,
        });
      },
    },
  });

  return (
    <DataTable instance={table}>
      <DataTable.Toolbar>
        <DataTable.Search placeholder="Search experience types..." />
        <Button variant="primary" size="base" onClick={onCreate} className="ml-auto">
          Create
        </Button>
      </DataTable.Toolbar>

      <DataTable.Table />
      <DataTable.Pagination />
    </DataTable>
  );
};
