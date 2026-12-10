import { z } from 'zod';

export const ErrorResponse = z.object({
  error: z.string(),
  message: z.string(),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

export const OkResponse = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof OkResponse>;

/** Roles in a library, lowest first (ADR-0013, D13.1). */
export const MemberRole = z.enum(['viewer', 'editor', 'admin']);
export type MemberRole = z.infer<typeof MemberRole>;

/** Sign-out ends the app session; the browser then visits the provider's logout page. */
export const SignOutResponse = z.object({ ok: z.literal(true), redirectTo: z.string() });
export type SignOutResponse = z.infer<typeof SignOutResponse>;

export const LibraryMembership = z.object({
  id: z.uuid(),
  name: z.string(),
  role: MemberRole,
});
export type LibraryMembership = z.infer<typeof LibraryMembership>;

export const PendingLibrary = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: z.iso.datetime(),
});
export type PendingLibrary = z.infer<typeof PendingLibrary>;

/** The signed-in account and where it can go (ADR-0010, D10.2). */
export const MeResponse = z.object({
  account: z.object({ id: z.uuid(), email: z.string(), name: z.string().nullable() }),
  /** Approved libraries the account belongs to, oldest membership first. */
  libraries: z.array(LibraryMembership),
  /** Libraries it asked for that are waiting for approval (D10.3). */
  pending: z.array(PendingLibrary),
  /** The library `/` opens, if the account still belongs to it. */
  lastLibraryId: z.uuid().nullable(),
});
export type MeResponse = z.infer<typeof MeResponse>;

export const CreateLibraryRequest = z.object({
  name: z.string().trim().min(1, 'Give the library a name').max(100),
});
export type CreateLibraryRequest = z.infer<typeof CreateLibraryRequest>;
