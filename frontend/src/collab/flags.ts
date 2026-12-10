export interface CollabEnv {
  VITE_PRO_BUILD?: string | boolean;
  VITE_DESKTOP?: string | boolean;
  VITE_COLLAB?: string | boolean;
}

/** OSS web builds only; pro and desktop builds never expose /projects. */
export function collabRoutesEnabled(env: CollabEnv): boolean {
  return !env.VITE_PRO_BUILD && !env.VITE_DESKTOP;
}

/** The nav link and root redirect; VITE_COLLAB can opt out of the UI. */
export function collabUiEnabled(env: CollabEnv): boolean {
  return collabRoutesEnabled(env) && env.VITE_COLLAB !== 'false' && env.VITE_COLLAB !== false;
}
