// oidc-provider is ESM-only; Node 22.12+ loads it with require() (Phase 0 decision record).
type OidcModule = typeof import('oidc-provider');

let oidcModule: OidcModule | null = null;

export const loadOidc = (): OidcModule => {
  if (!oidcModule) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    oidcModule = require('oidc-provider') as OidcModule;
  }
  return oidcModule;
};

export type { OidcModule };
