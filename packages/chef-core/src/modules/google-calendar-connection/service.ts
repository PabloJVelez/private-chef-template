import type { Context } from '@medusajs/framework/types';
import type { EntityManager } from '@medusajs/framework/mikro-orm/knex';
import { InjectManager, InjectTransactionManager, MedusaContext, MedusaService } from '@medusajs/framework/utils';
import { GoogleConnection } from './models/google-connection';
import { GoogleOauthState } from './models/google-oauth-state';

/** What a calendar check needs to know. A disconnected (or never connected) store has none. */
export type GoogleCalendarConnection = {
  id: string;
  /** Only `active` is read; anything else is a connection that needs attention. */
  status: string;
  calendarId?: string | null;
  /** The generation: changes whenever the connection is replaced, so a check made before that is stale. */
  version?: string | null;
};

export type GoogleCalendarSyncMap = {
  connectionId: string;
  /** Only a versioned map for the current connection can identify a copy to ignore. */
  connectionVersion?: string | null;
  chefEventId: string;
  googleEventId: string;
};

export type ConnectionState = {
  status: 'none' | 'active' | 'needs_attention' | 'disconnected';
  generation: string;
  calendarId: string;
  reason: string | null;
  accessTokenEnc: string | null;
  accessTokenExpiresAt: number | null;
  refreshTokenEnc: string | null;
};

export const PRIMARY = 'google-primary';
/** The generation of a store that never connected. */
export const NO_GENERATION = 'none';
const CURRENT = `coalesce((select generation from chef_google_connection where id = '${PRIMARY}'), '${NO_GENERATION}')`;

type Ctx = Context<EntityManager>;
type Rows = Record<string, any>[];
const now = () => new Date().toISOString();

/**
 * Storage only. Every write is one short transaction that names the generation it applies to, and changes nothing if
 * the connection was replaced since. Values ending in `_enc` arrive sealed (lib/google/crypto.ts).
 */
class GoogleCalendarConnectionModuleService extends MedusaService({ GoogleConnection, GoogleOauthState }) {
  private run(context: Ctx, sql: string, params: unknown[] = []) {
    return context.transactionManager!.execute(sql, params as any[]) as unknown as Promise<Rows>;
  }

  async readConnection(): Promise<ConnectionState> {
    const [row] = (await this.listGoogleConnections({ id: PRIMARY }, { take: 1 })) as any[];
    return {
      status: row?.status ?? 'none',
      generation: row?.generation ?? NO_GENERATION,
      calendarId: row?.calendar_id ?? 'primary',
      reason: row?.last_error_code ?? null,
      accessTokenEnc: row?.access_token_enc ?? null,
      accessTokenExpiresAt: row?.access_token_expires_at ? new Date(row.access_token_expires_at).getTime() : null,
      refreshTokenEnc: row?.refresh_token_enc ?? null,
    };
  }

  async getPrimaryConnection(): Promise<GoogleCalendarConnection | null> {
    const { status, generation, calendarId } = await this.readConnection();
    return status === 'none' || status === 'disconnected' ? null : { id: PRIMARY, status, calendarId, version: generation };
  }

  /** No copies are written to Google yet, so none can be ignored. */
  async listGoogleCalendarSyncMaps(_filters: Record<string, unknown> = {}, _config: Record<string, unknown> = {}): Promise<GoogleCalendarSyncMap[]> {
    return [];
  }

  /** Saves an attempt and drops this admin's earlier ones (and expired ones), only for the connection they saw. */
  @InjectManager()
  async beginAuthorization(
    input: { id: string; stateHash: string; adminId: string; origin: string; expectedGeneration: string; codeVerifierEnc: string; expiresAt: string },
    @MedusaContext() context: Ctx = {},
  ): Promise<boolean> {
    return this.beginAuthorization_(input, context);
  }
  @InjectTransactionManager()
  protected async beginAuthorization_(input: any, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    const at = now();
    const saved = await this.run(context,
      `insert into chef_google_oauth_state (id, state_hash, admin_user_id, origin, expected_generation, code_verifier_enc, expires_at, created_at, updated_at)
       select ?, ?, ?, ?, ?, ?, ?, ?, ? where ? = ${CURRENT} returning id`,
      [input.id, input.stateHash, input.adminId, input.origin, input.expectedGeneration, input.codeVerifierEnc, input.expiresAt, at, at, input.expectedGeneration]);
    if (!saved.length) return false;
    await this.run(context, 'delete from chef_google_oauth_state where id <> ? and (admin_user_id = ? or expires_at <= ?)', [input.id, input.adminId, at]);
    return true;
  }

  /** Uses an attempt up: once, in time, by the same admin at the same origin, for the connection it was started for. */
  @InjectManager()
  async consumeAuthorization(input: { stateHash: string; adminId: string; origin: string }, @MedusaContext() context: Ctx = {}) {
    return this.consumeAuthorization_(input, context);
  }
  @InjectTransactionManager()
  protected async consumeAuthorization_(
    input: { stateHash: string; adminId: string; origin: string },
    @MedusaContext() context: Ctx = {},
  ): Promise<{ id: string; expectedGeneration: string; codeVerifierEnc: string; expiresAt: string } | null> {
    const at = now();
    const [row] = await this.run(context,
      `update chef_google_oauth_state set consumed_at = ?, updated_at = ?
       where state_hash = ? and admin_user_id = ? and origin = ? and consumed_at is null and expires_at > ? and expected_generation = ${CURRENT}
       returning id, expected_generation, code_verifier_enc, expires_at`,
      [at, at, input.stateHash, input.adminId, input.origin, at]);
    return row ? { id: row.id, expectedGeneration: row.expected_generation, codeVerifierEnc: row.code_verifier_enc, expiresAt: row.expires_at } : null;
  }

  /** Ends an attempt that will store nothing. */
  @InjectManager()
  async endAuthorization(id: string, @MedusaContext() context: Ctx = {}) {
    return this.endAuthorization_(id, context);
  }
  @InjectTransactionManager()
  protected async endAuthorization_(id: string, @MedusaContext() context: Ctx = {}) {
    await this.run(context, 'delete from chef_google_oauth_state where id = ?', [id]);
  }

  /** Stores the connection an attempt produced, once, only if nothing replaced the one it was started for. */
  @InjectManager()
  async storeConnection(
    input: { attemptId: string; generation: string; scope: string; adminId: string; accessTokenEnc: string; accessTokenExpiresAt: string; refreshTokenEnc: string },
    @MedusaContext() context: Ctx = {},
  ): Promise<boolean> {
    return this.storeConnection_(input, context);
  }
  @InjectTransactionManager()
  protected async storeConnection_(input: any, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    const at = now();
    const [attempt] = await this.run(context,
      'delete from chef_google_oauth_state where id = ? and consumed_at is not null returning expected_generation, expires_at', [input.attemptId]);
    // Recheck in the same transaction as the write. Never commit a late exchange, even after a pause.
    if (!attempt || !(Date.parse(attempt.expires_at) > Date.now())) return false;
    const stored = await this.run(context,
      `insert into chef_google_connection (id, generation, status, calendar_id, scope, admin_user_id, access_token_enc, access_token_expires_at, refresh_token_enc, last_error_code, created_at, updated_at)
       select ?, ?, 'active', 'primary', ?, ?, ?, ?, ?, null, ?, ? where ? = ${CURRENT}
       on conflict (id) do update set generation = excluded.generation, status = excluded.status, calendar_id = excluded.calendar_id, scope = excluded.scope,
         admin_user_id = excluded.admin_user_id, access_token_enc = excluded.access_token_enc, access_token_expires_at = excluded.access_token_expires_at,
         refresh_token_enc = excluded.refresh_token_enc, last_error_code = null, updated_at = excluded.updated_at
       returning id`,
      [PRIMARY, input.generation, input.scope, input.adminId, input.accessTokenEnc, input.accessTokenExpiresAt, input.refreshTokenEnc, at, at, attempt.expected_generation]);
    return stored.length === 1;
  }

  /** A refreshed access token, and the refresh token if Google replaced it. Keeps the generation. */
  @InjectManager()
  async saveRefresh(
    input: { generation: string; accessTokenEnc: string; accessTokenExpiresAt: string; refreshTokenEnc: string | null },
    @MedusaContext() context: Ctx = {},
  ): Promise<boolean> {
    return this.saveRefresh_(input, context);
  }
  @InjectTransactionManager()
  protected async saveRefresh_(input: any, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    return (await this.run(context,
      `update chef_google_connection set access_token_enc = ?, access_token_expires_at = ?, refresh_token_enc = coalesce(?, refresh_token_enc), updated_at = ?
       where id = ? and generation = ? and status = 'active' returning id`,
      [input.accessTokenEnc, input.accessTokenExpiresAt, input.refreshTokenEnc, now(), PRIMARY, input.generation])).length === 1;
  }

  /** Google refused the refresh token: only a new sign-in helps. Its credentials are erased. */
  @InjectManager()
  async markNeedsAttention(input: { generation: string; reason: string }, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    return this.markNeedsAttention_(input, context);
  }
  @InjectTransactionManager()
  protected async markNeedsAttention_(input: any, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    return (await this.run(context,
      `update chef_google_connection set status = 'needs_attention', last_error_code = ?, access_token_enc = null, access_token_expires_at = null, refresh_token_enc = null, updated_at = ?
       where id = ? and generation = ? and status = 'active' returning id`,
      [input.reason, now(), PRIMARY, input.generation])).length === 1;
  }

  /** Drops exactly the cached access token Google refused, not one that replaced it meanwhile. */
  @InjectManager()
  async dropAccessToken(input: { generation: string; accessTokenEnc: string }, @MedusaContext() context: Ctx = {}) {
    return this.dropAccessToken_(input, context);
  }
  @InjectTransactionManager()
  protected async dropAccessToken_(input: any, @MedusaContext() context: Ctx = {}) {
    await this.run(context,
      `update chef_google_connection set access_token_enc = null, access_token_expires_at = null, updated_at = ? where id = ? and generation = ? and access_token_enc = ?`,
      [now(), PRIMARY, input.generation, input.accessTokenEnc]);
  }

  /** Erases the credentials and every attempt, only for the connection the chef saw. The row stays as a marker. */
  @InjectManager()
  async disconnectConnection(input: { expectedGeneration: string; generation: string }, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    return this.disconnectConnection_(input, context);
  }
  @InjectTransactionManager()
  protected async disconnectConnection_(input: any, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    const done = await this.run(context,
      `update chef_google_connection set generation = ?, status = 'disconnected', scope = null, admin_user_id = null, access_token_enc = null,
         access_token_expires_at = null, refresh_token_enc = null, last_error_code = null, updated_at = ?
       where id = ? and generation = ? and status <> 'disconnected' returning id`,
      [input.generation, now(), PRIMARY, input.expectedGeneration]);
    if (!done.length) return false;
    await this.run(context, 'delete from chef_google_oauth_state');
    return true;
  }

  /**
   * After a store was restored from an earlier copy: that copy can hold credentials the chef has since removed, and a
   * valid attempt with the generation it expects. Drops both, and starts a new generation so that nothing begun before
   * the restore matches. Required checks need attention even if the copy lost the connection row.
   */
  @InjectManager()
  async invalidateAfterRestore(generation: string, checksRequired: boolean, @MedusaContext() context: Ctx = {}) {
    return this.invalidateAfterRestore_(generation, checksRequired, context);
  }
  @InjectTransactionManager()
  protected async invalidateAfterRestore_(generation: string, checksRequired: boolean, @MedusaContext() context: Ctx = {}): Promise<{ status: string; attemptsRemoved: number }> {
    const at = now();
    const removed = await this.run(context, 'delete from chef_google_oauth_state returning id');
    const [row] = await this.run(context,
      `insert into chef_google_connection (id, generation, status, calendar_id, last_error_code, created_at, updated_at)
       values (?, ?, ?, 'primary', ?, ?, ?)
       on conflict (id) do update set generation = excluded.generation,
         status = case when chef_google_connection.status = 'disconnected' then excluded.status else 'needs_attention' end,
         last_error_code = case when chef_google_connection.status = 'disconnected' then excluded.last_error_code else 'restored' end,
         access_token_enc = null, access_token_expires_at = null, refresh_token_enc = null, updated_at = excluded.updated_at, deleted_at = null
       returning status`,
      [PRIMARY, generation, checksRequired ? 'needs_attention' : 'disconnected', checksRequired ? 'restored' : null, at, at]);
    return { status: row.status, attemptsRemoved: removed.length };
  }

  /** Every sealed value, for key rotation. */
  async listSealed(): Promise<{ table: 'chef_google_connection' | 'chef_google_oauth_state'; column: string; id: string; row: string; value: string }[]> {
    const [connections, attempts] = (await Promise.all([this.listGoogleConnections({}), this.listGoogleOauthStates({})])) as any[][];
    return [
      ...connections.flatMap((c) => ['access_token_enc', 'refresh_token_enc'].filter((k) => c[k])
        .map((column) => ({ table: 'chef_google_connection' as const, column, id: c.id, row: c.generation, value: c[column] }))),
      ...attempts.map((s) => ({ table: 'chef_google_oauth_state' as const, column: 'code_verifier_enc', id: s.id, row: s.id, value: s.code_verifier_enc })),
    ];
  }

  /** Replaces one sealed value with the same secret under another key, unless it changed meanwhile. */
  @InjectManager()
  async replaceSealed(input: { table: string; column: string; id: string; value: string; next: string }, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    return this.replaceSealed_(input, context);
  }
  @InjectTransactionManager()
  protected async replaceSealed_(input: any, @MedusaContext() context: Ctx = {}): Promise<boolean> {
    const known: Record<string, string[]> = { chef_google_connection: ['access_token_enc', 'refresh_token_enc'], chef_google_oauth_state: ['code_verifier_enc'] };
    if (!known[input.table]?.includes(input.column)) throw new Error('Unknown sealed column.');
    return (await this.run(context, `update ${input.table} set ${input.column} = ?, updated_at = ? where id = ? and ${input.column} = ? returning id`,
      [input.next, now(), input.id, input.value])).length === 1;
  }
}

export default GoogleCalendarConnectionModuleService;
