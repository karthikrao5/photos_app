import type { Config } from '../config.ts';
import { passwordLoginMethod, type PasswordMethodOptions } from './methods/password.ts';
import type { OwnerLoginMethod } from './methods/types.ts';

/** Picks the owner login method from configuration (ADR-0009, D9.2). */
export function createLoginMethod(
  config: Pick<Config, 'AUTH_METHOD'>,
  deps: PasswordMethodOptions,
): OwnerLoginMethod {
  switch (config.AUTH_METHOD) {
    case 'password':
      return passwordLoginMethod(deps);
    // case 'oidc': return oidcLoginMethod(...)  -- external identity provider, not built yet.
    // Only one method is active at a time, so the password can't be a side door (D9.2).
  }
}
