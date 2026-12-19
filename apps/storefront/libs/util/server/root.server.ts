import type { SiteDetailsRootData } from '@libs/types';

import { footerNavigationItems, headerNavigationItems } from '@libs/config/site/navigation-items';
import { chefConfigFromProfile, type StoreChefProfile } from '@libs/config/chef/chef-profile';
import { siteSettings } from '@libs/config/site/site-settings';
import type { HttpTypes } from '@medusajs/types';
import { type LoaderFunctionArgs, data as remixData } from 'react-router';
import { RemixLoaderResponse } from 'types/remix';
import { config } from './config.server';
import { getSelectedRegionId, setSelectedRegionId } from './cookies.server';
import { enrichLineItems, retrieveCart } from './data/cart.server';
import { getCustomer } from './data/customer.server';
import { fetchProducts } from './products.server';
import { getSelectedRegion, listRegions } from './data/regions.server';
import { getMedusaTransport, isMedusaTransportError, medusaFetch } from './medusa-transport.server';

/**
 * Two-chef pilot on Cloudflare Workers: the root data through the request's Medusa transport (the Worker's own
 * service binding), not the SDK, which cannot use a binding. Carts and customer accounts are outside the pilot, so
 * they are empty here. A misconfigured storefront throws (503 error page).
 */
async function workersRootData(request: Request, context: unknown) {
  const read = async (path: string) => {
    const res = await medusaFetch(context, path);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  };
  /** A store API built before chef profiles has no such route (404); any other failure is an error. */
  const readProfile = async () => {
    const res = await medusaFetch(context, '/store/chef-profile');
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`/store/chef-profile: HTTP ${res.status}`);
    return ((await res.json()) as { chef_profile: StoreChefProfile | null }).chef_profile;
  };
  const [{ regions }, productsResponse, profile] = await Promise.all([
    read('/store/regions') as Promise<{ regions: HttpTypes.StoreRegion[] }>,
    (read('/store/products?limit=1&fields=id') as Promise<{ products: { id: string }[] }>).catch((error) => {
      if (isMedusaTransportError(error)) throw error;
      return { products: [] };
    }),
    readProfile(),
  ]);
  const selectedId = await getSelectedRegionId(request.headers);
  const region = regions.find((r) => r.id === selectedId) ?? regions[0];
  return { region, regions, productsResponse, cart: null, customer: null, chef: chefConfigFromProfile(profile, process.env.CHEF_DISPLAY_NAME) };
}

export const getRootLoader = async (args: LoaderFunctionArgs) => {
  try {
    return await rootLoader(args);
  } catch (error) {
    // a misconfigured storefront is a 503 error page with the reason, on every route
    if (isMedusaTransportError(error)) throw new Response(error.message, { status: 503, statusText: 'Store unavailable' });
    throw error;
  }
};

const rootLoader = async ({ request, context }: LoaderFunctionArgs) => {
  const onWorkers = getMedusaTransport(context).kind === 'service-binding';
  const { region, regions, productsResponse, cart, customer, chef } = onWorkers
    ? await workersRootData(request, context)
    : await (async () => {
        const region = await getSelectedRegion(request.headers);
        const [cart, regions, customer, productsResponse] = await Promise.all([
          retrieveCart(request),
          listRegions(),
          getCustomer(request),
          fetchProducts(request, { limit: 1, fields: 'id' }).catch(() => ({ products: [] })),
        ]);
        return { region, regions, productsResponse, cart, customer, chef: undefined };
      })();

  const headers = new Headers();

  const currentRegionCookieId = await getSelectedRegionId(headers);

  if (currentRegionCookieId !== region?.id) {
    await setSelectedRegionId(headers, region?.id!);
  }

  if (cart?.items?.length) {
    const enrichedItems = await enrichLineItems(cart?.items, cart?.region_id!);
    cart.items = enrichedItems as HttpTypes.StoreCartLineItem[];
  }

  const fontLinks: string[] = [];

  return remixData(
    {
      fontLinks,
      env: {
        NODE_ENV: config.NODE_ENV,
        ENVIRONMENT: config.ENVIRONMENT,
        STRIPE_PUBLIC_KEY: config.STRIPE_PUBLIC_KEY,
        PUBLIC_MEDUSA_API_URL: config.PUBLIC_MEDUSA_API_URL,
        STOREFRONT_URL: config.STOREFRONT_URL,
        SENTRY_DSN: config.SENTRY_DSN,
        SENTRY_ENVIRONMENT: config.SENTRY_ENVIRONMENT,
        EVENT_LOGGING: config.EVENT_LOGGING,
      },
      customer,
      regions,
      region,
      hasPublishedProducts: productsResponse.products.length > 0,
      siteDetails: {
        store: {
          // a chef's Worker shows its own store's chef; CHEF_DISPLAY_NAME names a store that has no profile yet
          name: chef?.displayName || process.env.CHEF_DISPLAY_NAME || 'Private Chef',
          branded: Boolean(chef || process.env.CHEF_DISPLAY_NAME),
        },
        settings: chef ? { ...siteSettings, description: chef.seo.description } : siteSettings,
        chef,
        // the social gallery is not part of a chef's Worker yet
        headerNavigationItems: headerNavigationItems.filter((item) => !chef || item.url !== '/gallery'),
        footerNavigationItems: footerNavigationItems.filter((item) => !chef || item.url !== '/gallery'),
      } as SiteDetailsRootData,
      cart: cart,
    },
    { headers },
  );
};

export type RootLoader = typeof getRootLoader;

export type RootLoaderResponse = RemixLoaderResponse<typeof getRootLoader>['data'];
