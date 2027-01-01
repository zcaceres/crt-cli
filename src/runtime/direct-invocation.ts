import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Return true when `argv1` (following symlinks such as `node_modules/.bin/crt`) resolves to `moduleUrl`. */
export const isDirectInvocation = (argv1: string | undefined, moduleUrl: string): boolean => {
  if (argv1 === undefined) return false;
  try {
    return pathToFileURL(realpathSync(argv1)).href === moduleUrl;
  } catch {
    return pathToFileURL(argv1).href === moduleUrl;
  }
};
