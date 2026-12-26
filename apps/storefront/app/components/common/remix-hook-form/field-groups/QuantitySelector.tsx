import { StoreProductVariant } from '@medusajs/types';
import clsx from 'clsx';
import { type FC, useId } from 'react';
import { Controller } from 'react-hook-form';
import { useRemixFormContext } from 'remix-hook-form';

interface QuantitySelectorProps {
  variant: StoreProductVariant | undefined;
  maxInventory?: number;
  /** Lowest selectable quantity (default 1). Options run from this value up to available inventory. */
  minQuantity?: number;
  formatQuantity?: (value: number) => string;
  className?: string;
  formId?: string;
  onChange?: (quantity: number) => void;
  customInventoryQuantity?: number; // New prop for custom inventory quantity
}

export const QuantitySelector: FC<QuantitySelectorProps> = ({
  className,
  variant,
  maxInventory = 10,
  minQuantity = 1,
  formatQuantity = String,
  onChange,
  customInventoryQuantity,
}) => {
  const formContext = useRemixFormContext();
  const quantityId = useId();

  if (!formContext) {
    console.error('QuantitySelector must be used within a RemixFormProvider');
    return null;
  }

  const { control } = formContext;

  const variantInventory =
    customInventoryQuantity !== undefined
      ? customInventoryQuantity
      : variant?.manage_inventory && !variant.allow_backorder
        ? variant.inventory_quantity || 0
        : maxInventory;

  // When `customInventoryQuantity` is provided, trust it as the upper bound;
  // otherwise fall back to the legacy `maxInventory` cap.
  const maxOptions =
    customInventoryQuantity !== undefined
      ? variantInventory
      : Math.min(variantInventory, maxInventory);

  const minQ = Math.max(1, Math.floor(minQuantity))
  const safeMin = Math.min(minQ, Math.max(1, maxOptions))
  const optionCount = Math.max(0, maxOptions - safeMin + 1)
  const optionsArray = Array.from({ length: optionCount }, (_, index) => {
    const value = safeMin + index
    return {
      label: formatQuantity(value),
      value,
    }
  })

  return (
    <Controller
      name="quantity"
      control={control}
      render={({ field }) => (
        <div className={clsx('min-w-0 w-full', className)}>
          <label htmlFor={quantityId} className="mb-1 block font-medium text-primary-700">
            Quantity
          </label>
          <select
            {...field}
            id={quantityId}
            className="h-12 w-full rounded-lg border-primary-300 bg-white pl-4 pr-9 font-semibold text-primary-900 transition-colors hover:border-primary-500 focus:border-primary-700 focus:ring-primary-700"
            value={String(
              optionsArray.some((o) => o.value === Number(field.value))
                ? field.value
                : optionsArray[0]?.value ?? 1,
            )}
            onChange={(e) => {
              const value = parseInt(e.target.value, 10);
              field.onChange(value);
              onChange?.(value);
            }}
            disabled={optionsArray.length === 0}
          >
            {optionsArray.length === 0 ? (
              <option value="">Unavailable</option>
            ) : (
              optionsArray.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))
            )}
          </select>
        </div>
      )}
    />
  );
};
