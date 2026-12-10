import type {
  CreateLibraryInviteRequest,
  LibraryInvite,
  LibraryInviteStatus,
  Member,
  MemberRole,
  RedeemRefusal,
} from '@photos/shared';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Db } from '../db/client.ts';
import {
  currentLibraryId,
  outsideScope,
  scopedDb,
  withCodeLookup,
  withLibrary,
} from '../db/scope.ts';
import { formatCode, generateCode, hashCode, normalizeCode } from '../sharing/invites.ts';

/**
 * Members and library invites (ADR-0013). Runs in the library's scope (row-level security);
 * redeeming starts in the account's scope and joins in the invite's library.
 */

export class MemberError extends Error {
  constructor(
    readonly code: 'last_admin' | 'not_member' | 'invite_not_found',
    message: string,
  ) {
    super(message);
  }
}

export class RedeemError extends Error {
  constructor(
    readonly reason: RedeemRefusal,
    message: string,
  ) {
    super(message);
  }
}

const LAST_ADMIN = 'A library always keeps at least one admin: make someone else an admin first.';

const REFUSALS: Record<RedeemRefusal, string> = {
  not_found: 'That invite code isn’t valid. Check it, or ask for a new one.',
  expired: 'That invite has expired. Ask for a new one.',
  revoked: 'That invite was withdrawn. Ask for a new one.',
  used_up: 'That invite has already been used. Ask for a new one.',
  library_pending: 'That library isn’t open yet. Try again once it’s approved.',
};

const CODE_LENGTH = 12;
const ALPHABET = /^[0-9A-HJKMNP-TV-Z]+$/;

type InviteRow = {
  id: string;
  role: MemberRole;
  expires_at: Date;
  max_uses: number | null;
  uses: number;
  created_at: Date;
  revoked_at: Date | null;
  created_by: string | null;
  joined: { name: string | null; joinedAt: string }[];
};

function inviteStatus(r: {
  revoked_at: Date | null;
  expires_at: Date;
  max_uses: number | null;
  uses: number;
}): LibraryInviteStatus {
  if (r.revoked_at) return 'revoked';
  if (r.expires_at.getTime() <= Date.now()) return 'expired';
  if (r.max_uses !== null && r.uses >= r.max_uses) return 'used_up';
  return 'active';
}

const toInvite = (r: InviteRow): LibraryInvite => ({
  id: r.id,
  role: r.role,
  status: inviteStatus(r),
  expiresAt: r.expires_at.toISOString(),
  maxUses: r.max_uses,
  uses: r.uses,
  createdAt: r.created_at.toISOString(),
  createdBy: r.created_by,
  joined: r.joined,
});

/** `db` is the scoped connection (scopedDb): every call runs in the current library. */
export function createMembersService(db: Db) {
  /**
   * Runs `fn` in a transaction holding the library's admin memberships locked, with the
   * current admins' ids: concurrent role changes, removals and leaves take turns, so two
   * demotions can't both see "there's another admin".
   */
  async function withAdminsLocked<T>(fn: (tx: Db, admins: Set<string>) => Promise<T>): Promise<T> {
    return db.transaction(async (tx) => {
      const rows = await tx.execute<{ account_id: string }>(sql`
        select account_id from memberships
        where library_id = ${currentLibraryId()} and role = 'admin'
        order by account_id for update`);
      return fn(tx as unknown as Db, new Set(rows.rows.map((r) => r.account_id)));
    });
  }

  const wouldLeaveNoAdmin = (admins: Set<string>, accountId: string) =>
    admins.size === 1 && admins.has(accountId);

  async function list(you: string): Promise<Member[]> {
    const rows = await db.execute<{
      account_id: string;
      name: string | null;
      email: string;
      role: MemberRole;
      joined_at: Date;
    }>(sql`
      select m.account_id, a.name, a.email, m.role, m.joined_at
      from memberships m join accounts a on a.id = m.account_id
      where m.library_id = ${currentLibraryId()}
      order by m.role = 'admin' desc, lower(coalesce(a.name, a.email))`);
    return rows.rows.map((r) => ({
      accountId: r.account_id,
      name: r.name,
      email: r.email,
      role: r.role,
      joinedAt: new Date(r.joined_at).toISOString(),
      you: r.account_id === you,
    }));
  }

  async function setRole(accountId: string, role: MemberRole): Promise<void> {
    await withAdminsLocked(async (tx, admins) => {
      if (role !== 'admin' && wouldLeaveNoAdmin(admins, accountId)) {
        throw new MemberError('last_admin', LAST_ADMIN);
      }
      const updated = await tx.execute(sql`
        update memberships set role = ${role}
        where library_id = ${currentLibraryId()} and account_id = ${accountId}`);
      if (!updated.rowCount) throw new MemberError('not_member', 'Not a member of this library.');
    });
  }

  /** Removing a member, or a member leaving (D13.3): access ends on their next request. */
  async function remove(accountId: string): Promise<void> {
    await withAdminsLocked(async (tx, admins) => {
      if (wouldLeaveNoAdmin(admins, accountId)) throw new MemberError('last_admin', LAST_ADMIN);
      const deleted = await tx.execute(sql`
        delete from memberships
        where library_id = ${currentLibraryId()} and account_id = ${accountId}`);
      if (!deleted.rowCount) throw new MemberError('not_member', 'Not a member of this library.');
      // Their remembered library, so `/` doesn't try to open it.
      await tx.execute(sql`
        update accounts set last_library_id = null
        where id = ${accountId} and last_library_id = ${currentLibraryId()}`);
    });
  }

  const inviteSelect = sql`
    select v.id, v.role, v.expires_at, v.max_uses, v.uses, v.created_at, v.revoked_at,
      (select coalesce(c.name, c.email) from accounts c where c.id = v.created_by) as created_by,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', (select coalesce(a.name, a.email) from accounts a where a.id = u.account_id),
          'joinedAt', to_char(u.joined_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          order by u.joined_at)
        from library_invite_uses u where u.invite_id = v.id), '[]') as joined
    from library_invites v`;

  async function listInvites(): Promise<LibraryInvite[]> {
    const rows = await db.execute<InviteRow>(sql`${inviteSelect} order by v.created_at desc`);
    return rows.rows.map((r) => toInvite({ ...r, ...dates(r) }));
  }

  async function createInvite(
    req: Required<CreateLibraryInviteRequest>,
    createdBy: string,
  ): Promise<{ invite: LibraryInvite; code: string }> {
    const code = generateCode();
    const expiresAt = new Date(Date.now() + req.expiresInDays * 86_400_000);
    const inserted = await db.execute<{ id: string }>(sql`
      insert into library_invites (role, code_hash, expires_at, max_uses, created_by)
      values (${req.role}, ${hashCode(code)}, ${expiresAt}, ${req.maxUses}, ${createdBy})
      returning id`);
    const id = inserted.rows[0]!.id;
    const [row] = (await db.execute<InviteRow>(sql`${inviteSelect} where v.id = ${id}`)).rows;
    return { invite: toInvite({ ...row!, ...dates(row!) }), code: formatCode(code) };
  }

  /** Stops new joins; people who already joined stay (D13.2). */
  async function revokeInvite(id: string): Promise<void> {
    const updated = await db.execute(sql`
      update library_invites set revoked_at = coalesce(revoked_at, now()) where id = ${id}`);
    if (!updated.rowCount) throw new MemberError('invite_not_found', 'No such invite.');
  }

  return { list, setRole, remove, listInvites, createInvite, revokeInvite };
}

/** node-postgres returns timestamps from raw SQL as Date, but jsonb/aggregates as strings. */
function dates(r: InviteRow) {
  return {
    expires_at: new Date(r.expires_at),
    created_at: new Date(r.created_at),
    revoked_at: r.revoked_at ? new Date(r.revoked_at) : null,
  };
}

export type MembersService = ReturnType<typeof createMembersService>;

/**
 * Joins a library with an invite code (D13.2). Finds the invite through the code-lookup
 * policy, then, in the invite's library and one transaction: locks the invite, refuses with a
 * reason if it can't be used, and otherwise adds the membership, counts the use and records
 * who joined. Already a member: succeeds and changes nothing.
 */
export async function redeemLibraryInvite(
  pool: pg.Pool,
  accountId: string,
  code: string,
): Promise<{ libraryId: string; joined: boolean }> {
  const normalized = normalizeCode(code);
  if (normalized.length !== CODE_LENGTH || !ALPHABET.test(normalized)) {
    throw new RedeemError('not_found', REFUSALS.not_found);
  }
  const codeHash = hashCode(normalized);
  return outsideScope(async () => {
    const found = await withCodeLookup(pool, codeHash, async (lookup) => {
      const [row] = (
        await lookup.execute<{ id: string; library_id: string }>(
          sql`select id, library_id from library_invites where code_hash = ${codeHash}`,
        )
      ).rows;
      return row ?? null;
    });
    if (!found) throw new RedeemError('not_found', REFUSALS.not_found);
    const libraryId = found.library_id;

    return withLibrary(pool, libraryId, accountId, async () =>
      scopedDb().transaction(async (tx) => {
        const [invite] = (
          await tx.execute<{
            id: string;
            role: MemberRole;
            expires_at: Date;
            max_uses: number | null;
            uses: number;
            revoked_at: Date | null;
          }>(sql`
            select id, role, expires_at, max_uses, uses, revoked_at from library_invites
            where id = ${found.id} for update`)
        ).rows;
        if (!invite) throw new RedeemError('not_found', REFUSALS.not_found);
        const [library] = (
          await tx.execute<{ status: string }>(
            sql`select status from libraries where id = ${libraryId}`,
          )
        ).rows;
        if (library?.status !== 'approved') {
          throw new RedeemError('library_pending', REFUSALS.library_pending);
        }
        const member = await tx.execute(sql`
          select 1 from memberships where library_id = ${libraryId} and account_id = ${accountId}`);
        if (member.rows.length) return { libraryId, joined: false };

        const status = inviteStatus({ ...invite, expires_at: new Date(invite.expires_at) });
        if (status !== 'active') throw new RedeemError(status, REFUSALS[status]);

        await tx.execute(sql`
          insert into memberships (library_id, account_id, role)
          values (${libraryId}, ${accountId}, ${invite.role})`);
        await tx.execute(sql`update library_invites set uses = uses + 1 where id = ${invite.id}`);
        await tx.execute(sql`
          insert into library_invite_uses (invite_id, account_id) values (${invite.id}, ${accountId})
          on conflict do nothing`);
        return { libraryId, joined: true };
      }),
    );
  });
}
