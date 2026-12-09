import { z } from 'zod';

export const MIN_PASSWORD_LENGTH = 12;

export const ErrorResponse = z.object({
  error: z.string(),
  message: z.string(),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

/**
 * How the owner signs in (ADR-0009). The login page renders from this, so adding an external
 * identity provider changes the response, not the page's routing.
 */
export const LoginMethod = z.discriminatedUnion('type', [
  z.object({ type: z.literal('password') }),
  z.object({ type: z.literal('redirect'), label: z.string(), startUrl: z.string() }),
]);
export type LoginMethod = z.infer<typeof LoginMethod>;

export const AuthConfigResponse = z.object({
  /** True until the owner has created a password on first run (D9.1). */
  setupRequired: z.boolean(),
  /** First-run setup needs the server's SETUP_TOKEN (shown in the deployment config). */
  setupTokenRequired: z.boolean(),
  method: LoginMethod,
});
export type AuthConfigResponse = z.infer<typeof AuthConfigResponse>;

export const SessionResponse = z.object({
  kind: z.literal('owner'),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export type SessionResponse = z.infer<typeof SessionResponse>;

const NewPassword = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters`)
  .max(1024);

export const SetupRequest = z.object({
  password: NewPassword,
  token: z.string().max(1024).optional(),
});
export type SetupRequest = z.infer<typeof SetupRequest>;

export const PasswordLoginRequest = z.object({ password: z.string().min(1).max(1024) });
export type PasswordLoginRequest = z.infer<typeof PasswordLoginRequest>;

export const ChangePasswordRequest = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: NewPassword,
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

export const OkResponse = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof OkResponse>;
