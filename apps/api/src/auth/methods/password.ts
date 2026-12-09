import {
  ChangePasswordRequest,
  ErrorResponse,
  OkResponse,
  PasswordLoginRequest,
  SetupRequest,
} from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createHash, timingSafeEqual } from 'node:crypto';
import { hashPassword, type ScryptParams, DEFAULT_SCRYPT, verifyPassword } from '../password.ts';
import type { OwnerStore } from '../owner.ts';
import type { LoginMethodContext, OwnerLoginMethod } from './types.ts';

export interface PasswordMethodOptions {
  owner: OwnerStore;
  scrypt?: ScryptParams;
  /** Attempts per client IP per window on setup, login and password change (D9.1). */
  rateLimit?: { max: number; timeWindow: string | number };
  /** When set, first-run setup must present this token. */
  setupToken?: string;
}

const digest = (v: string) => createHash('sha256').update(v).digest();
const tokenMatches = (given: string | undefined, expected: string) =>
  given !== undefined && timingSafeEqual(digest(given), digest(expected));

const fail = (error: string, message: string) => ({ error, message });

/** Built-in password sign-in (ADR-0009, D9.1). */
export function passwordLoginMethod(opts: PasswordMethodOptions): OwnerLoginMethod {
  const params = opts.scrypt ?? DEFAULT_SCRYPT;
  const rateLimit = opts.rateLimit ?? { max: 10, timeWindow: '1 minute' };

  const routes: FastifyPluginAsyncZod<LoginMethodContext> = async (app, ctx) => {
    app.post(
      '/setup',
      {
        config: { access: 'public', rateLimit },
        schema: {
          tags: ['auth'],
          summary: 'First run: create the owner password and sign in',
          body: SetupRequest,
          response: { 200: OkResponse, 403: ErrorResponse, 409: ErrorResponse },
        },
      },
      async (req, reply) => {
        if (opts.setupToken && !tokenMatches(req.body.token, opts.setupToken)) {
          return reply.code(403).send(fail('invalid_setup_token', 'The setup token is incorrect.'));
        }
        const created = await opts.owner.setInitialPassword(
          await hashPassword(req.body.password, params),
        );
        if (!created) {
          return reply
            .code(409)
            .send(fail('already_set_up', 'The owner password has already been created.'));
        }
        await ctx.startOwnerSession(req, reply);
        return { ok: true as const };
      },
    );

    app.post(
      '/login',
      {
        config: { access: 'public', rateLimit },
        schema: {
          tags: ['auth'],
          summary: 'Sign in with the owner password',
          body: PasswordLoginRequest,
          response: { 200: OkResponse, 401: ErrorResponse, 409: ErrorResponse },
        },
      },
      async (req, reply) => {
        const hash = await opts.owner.getPasswordHash();
        if (!hash) {
          return reply.code(409).send(fail('setup_required', 'Create the owner password first.'));
        }
        if (!(await verifyPassword(req.body.password, hash))) {
          return reply.code(401).send(fail('invalid_credentials', 'Incorrect password.'));
        }
        await ctx.startOwnerSession(req, reply);
        return { ok: true as const };
      },
    );

    app.post(
      '/change-password',
      {
        config: { access: 'owner', rateLimit },
        schema: {
          tags: ['auth'],
          summary: 'Change the owner password; signs out every other device',
          body: ChangePasswordRequest,
          response: { 200: OkResponse, 401: ErrorResponse },
        },
      },
      async (req, reply) => {
        const hash = await opts.owner.getPasswordHash();
        if (!hash || !(await verifyPassword(req.body.currentPassword, hash))) {
          return reply
            .code(401)
            .send(fail('invalid_credentials', 'Current password is incorrect.'));
        }
        await opts.owner.changePassword(await hashPassword(req.body.newPassword, params));
        await ctx.revokeAllOwnerSessions();
        await ctx.startOwnerSession(req, reply);
        return { ok: true as const };
      },
    );
  };

  return {
    id: 'password',
    async describe() {
      return {
        method: { type: 'password' },
        setupRequired: (await opts.owner.getPasswordHash()) === null,
        setupTokenRequired: opts.setupToken !== undefined,
      };
    },
    routes,
  };
}
