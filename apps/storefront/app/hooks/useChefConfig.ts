import { type ChefConfig, getChefConfig } from '@libs/config/chef/chef-config';
import type { UIMatch } from 'react-router';
import { useSiteDetails } from './useSiteDetails';

/** This store's chef, from the root loader (the built-in configuration outside a chef's Worker). */
export const useChefConfig = (): ChefConfig => useSiteDetails().chef ?? getChefConfig();

/** The same, in a route's `meta` function. */
export const chefConfigFromMatches = (matches: readonly unknown[]): ChefConfig => {
  const root = matches[0] as UIMatch<{ siteDetails?: { chef?: ChefConfig } }> | undefined;
  return root?.data?.siteDetails?.chef ?? getChefConfig();
};
