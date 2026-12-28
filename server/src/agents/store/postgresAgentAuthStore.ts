import * as postgres from '../../db.postgres';
import type { A2aTaskRecord, AgentAuthStore, AgentGrant, AgentShareRequest, DirectApplyApproval, OAuthRecord, TripAgentSettings } from './agentAuthStoreTypes';

const parse = <T>(value: unknown): T => (typeof value === 'string' ? JSON.parse(value) : value) as T;
const iso = (value: unknown): string | null => (value == null ? null : value instanceof Date ? value.toISOString() : String(value));

const toRecord = (row: { payload: unknown; consumed_at: unknown }): OAuthRecord => ({
  payload: parse<Record<string, unknown>>(row.payload),
  consumedAt: iso(row.consumed_at),
});

const toGrant = (row: { data: unknown; revoked_at: unknown }): AgentGrant => ({ ...parse<AgentGrant>(row.data), revokedAt: iso(row.revoked_at) });

const toApproval = (row: Record<string, unknown>): DirectApplyApproval => ({
  tripId: String(row.trip_id), grantId: String(row.grant_id), approvedBy: String(row.approved_by),
  approvedAt: iso(row.approved_at) as string, revokedAt: iso(row.revoked_at),
});
const toShare = (row: { data: unknown; status: unknown }): AgentShareRequest => ({ ...parse<AgentShareRequest>(row.data), status: String(row.status) as AgentShareRequest['status'] });

const toA2aTask = (row: Record<string, unknown>): A2aTaskRecord => ({
  id: String(row.id), userId: String(row.user_id), grantId: String(row.grant_id), tripId: String(row.trip_id), contextId: String(row.context_id),
  state: String(row.state), skill: row.skill == null ? null : String(row.skill), messageId: row.message_id == null ? null : String(row.message_id),
  task: parse<Record<string, unknown>>(row.data),
  createdAt: iso(row.created_at) as string, updatedAt: iso(row.updated_at) as string, expiresAt: iso(row.expires_at) as string,
});

export const postgresAgentAuthStore: AgentAuthStore = {
  async putA2aTask(record) {
    await postgres.queryBlog(
      `INSERT INTO a2a_tasks (id, user_id, grant_id, trip_id, context_id, state, skill, message_id, data, created_at, updated_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, skill = EXCLUDED.skill, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, expires_at = EXCLUDED.expires_at`,
      [record.id, record.userId, record.grantId, record.tripId, record.contextId, record.state, record.skill, record.messageId, JSON.stringify(record.task), record.createdAt, record.updatedAt, record.expiresAt],
    );
  },
  async getA2aTask(id) {
    const { rows } = await postgres.queryBlog('SELECT * FROM a2a_tasks WHERE id = $1', [id]);
    return rows[0] ? toA2aTask(rows[0]) : null;
  },
  async listA2aTasks(grantId, options) {
    const params: unknown[] = [grantId];
    let where = 'grant_id = $1';
    if (options.contextId) { params.push(options.contextId); where += ` AND context_id = $${params.length}`; }
    if (options.before) { params.push(options.before); where += ` AND updated_at < $${params.length}::timestamptz`; }
    params.push(options.limit);
    const { rows } = await postgres.queryBlog(`SELECT * FROM a2a_tasks WHERE ${where} ORDER BY updated_at DESC LIMIT $${params.length}`, params);
    return rows.map(toA2aTask);
  },
  async listA2aTasksByContext(contextId, limit) {
    const { rows } = await postgres.queryBlog('SELECT * FROM a2a_tasks WHERE context_id = $1 LIMIT $2', [contextId, limit]);
    return rows.map(toA2aTask);
  },
  async listA2aTasksForUser(userId, limit) {
    const { rows } = await postgres.queryBlog('SELECT * FROM a2a_tasks WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2', [userId, limit]);
    return rows.map(toA2aTask);
  },
  async pruneA2aTasks(now, limit) {
    const { rows } = await postgres.queryBlog('SELECT id FROM a2a_tasks WHERE expires_at < $1::timestamptz LIMIT $2', [now, limit]);
    for (const row of rows) await postgres.queryBlog('DELETE FROM a2a_tasks WHERE id = $1', [row.id]);
    return rows.length;
  },
  async deleteA2aTasksForUser(userId) {
    const { rowCount } = await postgres.queryBlog('DELETE FROM a2a_tasks WHERE user_id = $1', [userId]);
    return rowCount ?? 0;
  },
  async getTripAgentSettings(tripId) {
    const { rows } = await postgres.queryBlog('SELECT trip_id, allow_direct_apply, updated_by, updated_at FROM agent_trip_settings WHERE trip_id = $1', [tripId]);
    const row = rows[0];
    return row ? { tripId: String(row.trip_id), allowDirectApply: Boolean(row.allow_direct_apply), updatedBy: row.updated_by ? String(row.updated_by) : null, updatedAt: iso(row.updated_at) as string } : null;
  },
  async setTripAgentSettings(settings: TripAgentSettings) {
    await postgres.queryBlog(
      `INSERT INTO agent_trip_settings (trip_id, allow_direct_apply, updated_by, updated_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (trip_id) DO UPDATE SET allow_direct_apply = EXCLUDED.allow_direct_apply, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
      [settings.tripId, settings.allowDirectApply, settings.updatedBy, settings.updatedAt],
    );
  },
  async putDirectApplyApproval(approval) {
    await postgres.queryBlog(
      `INSERT INTO agent_direct_apply_approvals (trip_id, grant_id, approved_by, approved_at, revoked_at) VALUES ($1, $2, $3, $4, NULL)
       ON CONFLICT (trip_id, grant_id) DO UPDATE SET approved_by = EXCLUDED.approved_by, approved_at = EXCLUDED.approved_at, revoked_at = NULL`,
      [approval.tripId, approval.grantId, approval.approvedBy, approval.approvedAt],
    );
  },
  async getDirectApplyApproval(tripId, grantId) {
    const { rows } = await postgres.queryBlog('SELECT * FROM agent_direct_apply_approvals WHERE trip_id = $1 AND grant_id = $2', [tripId, grantId]);
    return rows[0] ? toApproval(rows[0]) : null;
  },
  async listDirectApplyApprovals(tripId) {
    const { rows } = await postgres.queryBlog('SELECT * FROM agent_direct_apply_approvals WHERE trip_id = $1', [tripId]);
    return rows.map(toApproval);
  },
  async revokeDirectApplyApproval(tripId, grantId, at) {
    const { rowCount } = await postgres.queryBlog('UPDATE agent_direct_apply_approvals SET revoked_at = $3 WHERE trip_id = $1 AND grant_id = $2 AND revoked_at IS NULL', [tripId, grantId, at]);
    return (rowCount ?? 0) > 0;
  },
  async createShareRequest(request) {
    await postgres.queryBlog(
      'INSERT INTO agent_share_requests (id, trip_id, requested_by, request_hash, status, created_at, expires_at, data) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [request.id, request.tripId, request.requestedBy, request.requestHash, request.status, request.createdAt, request.expiresAt, JSON.stringify(request)],
    );
  },
  async getShareRequest(id) {
    const { rows } = await postgres.queryBlog('SELECT data, status FROM agent_share_requests WHERE id = $1', [id]);
    return rows[0] ? toShare(rows[0]) : null;
  },
  async findOpenShareRequest(tripId, requestHash, now) {
    const { rows } = await postgres.queryBlog("SELECT data, status FROM agent_share_requests WHERE trip_id = $1 AND request_hash = $2 AND status = 'pending' AND expires_at > $3::timestamptz ORDER BY created_at DESC LIMIT 1", [tripId, requestHash, now]);
    return rows[0] ? toShare(rows[0]) : null;
  },
  async listShareRequestsForTrip(tripId, limit) {
    const { rows } = await postgres.queryBlog('SELECT data, status FROM agent_share_requests WHERE trip_id = $1 ORDER BY created_at DESC LIMIT $2', [tripId, limit]);
    return rows.map(toShare);
  },
  async listShareRequestsForUser(userId, limit) {
    const { rows } = await postgres.queryBlog('SELECT data, status FROM agent_share_requests WHERE requested_by = $1 ORDER BY created_at DESC LIMIT $2', [userId, limit]);
    return rows.map(toShare);
  },
  async updateShareRequestIf(id, expected, patch) {
    const current = await this.getShareRequest(id);
    if (!current || !expected.includes(current.status)) return null;
    const next = { ...current, ...patch };
    const marks = expected.map((_, i) => `$${i + 4}`).join(', ');
    const { rowCount } = await postgres.queryBlog(`UPDATE agent_share_requests SET status = $2, data = $3 WHERE id = $1 AND status IN (${marks})`, [id, next.status, JSON.stringify(next), ...expected]);
    return (rowCount ?? 0) > 0 ? next : null;
  },
  async pruneShareRequests(before, limit) {
    const { rows } = await postgres.queryBlog('SELECT id FROM agent_share_requests WHERE created_at < $1::timestamptz LIMIT $2', [before, limit]);
    for (const row of rows) await postgres.queryBlog('DELETE FROM agent_share_requests WHERE id = $1', [row.id]);
    return rows.length;
  },
  async deleteShareRequestsForUser(userId) {
    const { rowCount } = await postgres.queryBlog('DELETE FROM agent_share_requests WHERE requested_by = $1', [userId]);
    return rowCount ?? 0;
  },
  async upsertOAuthRecord(model, idHash, payload, expiresAt, index) {
    await postgres.queryBlog(
      `INSERT INTO oauth_records (model, id_hash, payload, grant_id, uid_hash, expires_at, consumed_at)
       VALUES ($1, $2, $3, $4, $5, $6, NULL)
       ON CONFLICT (model, id_hash) DO UPDATE SET payload = EXCLUDED.payload, grant_id = EXCLUDED.grant_id,
         uid_hash = EXCLUDED.uid_hash, expires_at = EXCLUDED.expires_at`,
      [model, idHash, JSON.stringify(payload), index.grantHash ?? null, index.uidHash ?? null, expiresAt],
    );
  },
  async findOAuthRecord(model, idHash) {
    const { rows } = await postgres.queryBlog('SELECT payload, consumed_at FROM oauth_records WHERE model = $1 AND id_hash = $2', [model, idHash]);
    return rows[0] ? toRecord(rows[0]) : null;
  },
  async findOAuthRecordByUid(model, uidHash) {
    const { rows } = await postgres.queryBlog('SELECT payload, consumed_at FROM oauth_records WHERE model = $1 AND uid_hash = $2 LIMIT 1', [model, uidHash]);
    return rows[0] ? toRecord(rows[0]) : null;
  },
  async consumeOAuthRecord(model, idHash, at) {
    const { rowCount } = await postgres.queryBlog(
      'UPDATE oauth_records SET consumed_at = $3 WHERE model = $1 AND id_hash = $2 AND consumed_at IS NULL',
      [model, idHash, at],
    );
    return rowCount === 1;
  },
  async destroyOAuthRecord(model, idHash) {
    await postgres.queryBlog('DELETE FROM oauth_records WHERE model = $1 AND id_hash = $2', [model, idHash]);
  },
  async revokeOAuthRecordsByGrant(model, grantHash) {
    const { rowCount } = await postgres.queryBlog('DELETE FROM oauth_records WHERE model = $1 AND grant_id = $2', [model, grantHash]);
    return rowCount;
  },
  async pruneExpiredOAuthRecords(models, before, limit) {
    let deleted = 0;
    for (const model of models) {
      if (deleted >= limit) break;
      const { rows } = await postgres.queryBlog(
        'SELECT id_hash FROM oauth_records WHERE model = $1 AND expires_at < $2::timestamptz LIMIT $3',
        [model, before, limit - deleted],
      );
      for (const row of rows) {
        await postgres.queryBlog('DELETE FROM oauth_records WHERE model = $1 AND id_hash = $2', [model, row.id_hash]);
        deleted += 1;
      }
    }
    return deleted;
  },
  async pruneUnusedOAuthClients(before, limit) {
    const cap = Math.min(Math.max(limit, 1), 200);
    const activeRows = await postgres.queryBlog('SELECT DISTINCT client_id FROM agent_grants WHERE revoked_at IS NULL');
    const activeIds = new Set(activeRows.rows.map((r: { client_id: unknown }) => String(r.client_id)));
    let deleted = 0;
    let cursorCreatedAt: string | null = null;
    let cursorIdHash: string | null = null;
    for (let page = 0; page < 10 && deleted < cap; page += 1) {
      const pageResult: { rows: Array<{ id_hash: unknown; payload: unknown; created_at: unknown }> } = await postgres.queryBlog(
        cursorCreatedAt
          ? `SELECT id_hash, payload, created_at FROM oauth_records
             WHERE model = 'Client' AND created_at < $1::timestamptz
               AND (created_at > $2::timestamptz OR (created_at = $2::timestamptz AND id_hash > $3))
             ORDER BY created_at ASC, id_hash ASC LIMIT 200`
          : `SELECT id_hash, payload, created_at FROM oauth_records
             WHERE model = 'Client' AND created_at < $1::timestamptz
             ORDER BY created_at ASC, id_hash ASC LIMIT 200`,
        cursorCreatedAt ? [before, cursorCreatedAt, cursorIdHash] : [before],
      );
      const { rows } = pageResult;
      if (!rows.length) break;
      for (const row of rows) {
        if (deleted >= cap) break;
        const payload = parse<Record<string, unknown>>(row.payload);
        const clientId = typeof payload?.client_id === 'string' ? payload.client_id : null;
        if (clientId && activeIds.has(clientId)) continue;
        const res = await postgres.queryBlog("DELETE FROM oauth_records WHERE model = 'Client' AND id_hash = $1", [row.id_hash]);
        deleted += res.rowCount ?? 0;
      }
      if (rows.length < 200) break;
      const last = rows[rows.length - 1];
      cursorCreatedAt = iso(last.created_at);
      cursorIdHash = String(last.id_hash);
    }
    return deleted;
  },

  async putAgentGrant(grant) {
    await postgres.queryBlog(
      `INSERT INTO agent_grants (id, user_id, client_id, resource, revoked_at, created_at, data)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET revoked_at = EXCLUDED.revoked_at, data = EXCLUDED.data`,
      [grant.id, grant.userId, grant.clientId, grant.resource, grant.revokedAt, grant.createdAt, JSON.stringify(grant)],
    );
  },
  async getAgentGrant(id) {
    const { rows } = await postgres.queryBlog('SELECT data, revoked_at FROM agent_grants WHERE id = $1', [id]);
    return rows[0] ? toGrant(rows[0]) : null;
  },
  async listAgentGrantsForUser(userId) {
    const result: AgentGrant[] = [];
    let cursor: AgentGrant | undefined;
    for (;;) {
      const { rows } = await postgres.queryBlog(
        `SELECT data, revoked_at FROM agent_grants WHERE user_id = $1
         ${cursor ? 'AND (created_at < $2 OR (created_at = $2 AND id < $3))' : ''}
         ORDER BY created_at DESC, id DESC LIMIT 200`,
        cursor ? [userId, cursor.createdAt, cursor.id] : [userId],
      );
      const page = rows.map(toGrant);
      result.push(...page);
      if (page.length < 200) return result;
      cursor = page[page.length - 1];
    }
  },
  async revokeAgentGrant(id, at, reason) {
    const current = await this.getAgentGrant(id);
    if (!current) return null;
    if (current.revokedAt) return current;
    const next: AgentGrant = { ...current, revokedAt: at, revokedReason: reason };
    // Conditional on revoked_at still being empty, so two revocations keep the first reason.
    await postgres.queryBlog('UPDATE agent_grants SET revoked_at = $2, data = $3 WHERE id = $1 AND revoked_at IS NULL', [id, at, JSON.stringify(next)]);
    return this.getAgentGrant(id);
  },
  async pruneRevokedAgentGrants(before, limit) {
    const { rows } = await postgres.queryBlog(
      'SELECT id FROM agent_grants WHERE revoked_at < $1::timestamptz ORDER BY revoked_at ASC, id ASC LIMIT $2', [before, Math.min(Math.max(limit, 1), 200)],
    );
    let deleted = 0;
    for (const row of rows) {
      await postgres.queryBlog('DELETE FROM agent_direct_apply_approvals WHERE grant_id = $1', [row.id]);
      const result = await postgres.queryBlog('DELETE FROM agent_grants WHERE id = $1 AND revoked_at < $2::timestamptz', [row.id, before]);
      deleted += result.rowCount ?? 0;
    }
    return deleted;
  },
  async touchAgentGrant(id, at) {
    const current = await this.getAgentGrant(id);
    if (!current) return;
    await postgres.queryBlog('UPDATE agent_grants SET data = $2 WHERE id = $1', [id, JSON.stringify({ ...current, lastUsedAt: at })]);
  },
  async setAgentGrantScope(id, scope, allowed) {
    const grant = await this.getAgentGrant(id);
    if (!grant || grant.revokedAt) return null;
    const next = { ...grant, scopes: [...grant.scopes.filter((held) => held !== scope), ...(allowed ? [scope] : [])] };
    const { rowCount } = await postgres.queryBlog('UPDATE agent_grants SET data = $2 WHERE id = $1 AND revoked_at IS NULL', [id, JSON.stringify(next)]);
    return rowCount ? next : null;
  },
  async deleteAgentGrantsForUser(userId) {
    for (const grant of await this.listAgentGrantsForUser(userId)) {
      await postgres.queryBlog('DELETE FROM agent_direct_apply_approvals WHERE grant_id = $1', [grant.id]);
    }
    const { rowCount } = await postgres.queryBlog('DELETE FROM agent_grants WHERE user_id = $1', [userId]);
    return rowCount ?? 0;
  },
  async removeTripFromUserGrants(userId, tripId) {
    let changed = 0;
    for (const grant of await this.listAgentGrantsForUser(userId)) {
      if (!grant.tripIds.includes(tripId)) continue;
      const next = { ...grant, tripIds: grant.tripIds.filter((id) => id !== tripId) };
      await postgres.queryBlog('UPDATE agent_grants SET data = $2 WHERE id = $1', [grant.id, JSON.stringify(next)]);
      changed += 1;
    }
    return changed;
  },
  async addTripToGrant(grantId, tripId) {
    // Read-modify-write on one JSON column: re-read and retry so two trips created at the same time both end up in the grant.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const grant = await this.getAgentGrant(grantId);
      if (!grant || grant.revokedAt || grant.allTrips) return false;
      if (grant.tripIds.includes(tripId)) return true;
      await postgres.queryBlog('UPDATE agent_grants SET data = $2 WHERE id = $1 AND revoked_at IS NULL', [grantId, JSON.stringify({ ...grant, tripIds: [...grant.tripIds, tripId] })]);
    }
    return Boolean((await this.getAgentGrant(grantId))?.tripIds.includes(tripId));
  },
};
