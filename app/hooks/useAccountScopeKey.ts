import { useRef } from 'react';

/** Remount account-specific UI synchronously when its connection changes.
 * The React key is a counter, never a credential. */
export const useAccountScopeKey = (backendUrl: string, token: string | null | undefined): number => {
  const scope = useRef({ backendUrl, token, key: 0 });
  if (scope.current.backendUrl !== backendUrl || scope.current.token !== token) {
    scope.current = { backendUrl, token, key: scope.current.key + 1 };
  }
  return scope.current.key;
};
