export type CollabEnv = Record<string, unknown>;

function truthy(value: unknown): boolean {
  return value === true || value === 'true' || value === '1';
}

/** OSS web builds only; pro and desktop builds never expose /projects. */
export function collabRoutesEnabled(env: CollabEnv): boolean {
  return !truthy(env.VITE_PRO_BUILD) && !truthy(env.VITE_DESKTOP);
}

/** The nav link and root redirect; VITE_COLLAB can opt out of the UI. */
export function collabUiEnabled(env: CollabEnv): boolean {
  return collabRoutesEnabled(env) && env.VITE_COLLAB !== 'false' && env.VITE_COLLAB !== false;
}
