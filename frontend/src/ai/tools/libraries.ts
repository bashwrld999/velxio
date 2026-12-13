/**
 * Install an Arduino library for a build, and name the header when the
 * compiler cannot find one.
 */

import { installLibrary } from '../../services/libraryService';
import { argString, fail, ok } from './types';
import type { AgentTool } from './types';

/** arduino-cli's "fatal error: Foo.h: No such file or directory". */
export function missingLibraryError(stderr: string): string | null {
  const match = stderr.match(/fatal error:\s*([^\s:]+\.h):\s*No such file/i);
  if (!match) return null;
  return `Missing library for ${match[1]}. Call install_library with the library name and compile again.`;
}

export const installLibraryTool: AgentTool = {
  name: 'install_library',
  description:
    'Install an Arduino library by name (and optional version). Use when compile reports a missing header.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Library name, e.g. LiquidCrystal_I2C' },
      version: { type: 'string', description: 'Optional version' },
    },
    required: ['name'],
    additionalProperties: false,
  },
  async run(args) {
    const name = argString(args, 'name');
    if (!name) return fail('name is required.');
    const version = argString(args, 'version') ?? undefined;
    const result = await installLibrary(name, version);
    if (!result.success) {
      return fail(
        `Could not install ${name}${version ? `@${version}` : ''}: ${
          result.error ?? 'unknown error'
        }`,
      );
    }
    return ok(
      JSON.stringify({
        installed: name,
        version: result.requested_version ?? version ?? null,
      }),
      `installed ${name}`,
    );
  },
};
