import { MedusaService } from '@medusajs/framework/utils';
import { StripeRegistration } from './models/stripe-registration';

export default class StripeConnectAccountService extends MedusaService({ StripeRegistration }) {}
