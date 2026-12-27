import { Module } from '@medusajs/framework/utils';
import StripeConnectAccountService from './service';

export const STRIPE_CONNECT_ACCOUNT_MODULE = 'stripeConnectAccountModuleService';
export default Module(STRIPE_CONNECT_ACCOUNT_MODULE, { service: StripeConnectAccountService });
