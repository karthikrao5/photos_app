import { z } from 'zod';
import { MemberRole } from './auth.ts';

/** A library's members and invites (ADR-0013). */
export const Member = z.object({
  accountId: z.uuid(),
  name: z.string().nullable(),
  email: z.string(),
  role: MemberRole,
  joinedAt: z.iso.datetime(),
  /** The signed-in account. */
  you: z.boolean(),
});
export type Member = z.infer<typeof Member>;

export const MembersResponse = z.object({ members: z.array(Member) });
export type MembersResponse = z.infer<typeof MembersResponse>;

export const ChangeRoleRequest = z.object({ role: MemberRole });
export type ChangeRoleRequest = z.infer<typeof ChangeRoleRequest>;

export const LibraryInviteStatus = z.enum(['active', 'expired', 'used_up', 'revoked']);
export type LibraryInviteStatus = z.infer<typeof LibraryInviteStatus>;

export const LibraryInvite = z.object({
  id: z.uuid(),
  role: MemberRole,
  status: LibraryInviteStatus,
  expiresAt: z.iso.datetime(),
  /** Null: unlimited. */
  maxUses: z.number().int().nullable(),
  uses: z.number().int(),
  createdAt: z.iso.datetime(),
  createdBy: z.string().nullable(),
  /** Who joined with it. Members who have since left show as null names. */
  joined: z.array(z.object({ name: z.string().nullable(), joinedAt: z.iso.datetime() })),
});
export type LibraryInvite = z.infer<typeof LibraryInvite>;

export const LibraryInvitesResponse = z.object({ invites: z.array(LibraryInvite) });
export type LibraryInvitesResponse = z.infer<typeof LibraryInvitesResponse>;

export const CreateLibraryInviteRequest = z.object({
  role: MemberRole,
  /** 1 to 365 days; 7 by default. */
  expiresInDays: z.number().int().min(1).max(365).default(7),
  /** Null: unlimited. 1 by default. */
  maxUses: z.number().int().min(1).max(1000).nullable().default(1),
});
export type CreateLibraryInviteRequest = z.input<typeof CreateLibraryInviteRequest>;

/** The code and link are shown once (only a hash is stored). */
export const CreatedLibraryInvite = z.object({
  invite: LibraryInvite,
  code: z.string(),
  link: z.string(),
});
export type CreatedLibraryInvite = z.infer<typeof CreatedLibraryInvite>;

export const RedeemLibraryInviteRequest = z.object({ code: z.string().trim().min(1).max(64) });
export type RedeemLibraryInviteRequest = z.infer<typeof RedeemLibraryInviteRequest>;

export const RedeemLibraryInviteResponse = z.object({
  libraryId: z.uuid(),
  /** False when the account was already a member: nothing changed. */
  joined: z.boolean(),
});
export type RedeemLibraryInviteResponse = z.infer<typeof RedeemLibraryInviteResponse>;

/** Why a code didn't let you in. */
export const RedeemRefusal = z.enum([
  'not_found',
  'expired',
  'revoked',
  'used_up',
  'library_pending',
]);
export type RedeemRefusal = z.infer<typeof RedeemRefusal>;
