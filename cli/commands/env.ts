import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const USAGE = 'env set <key> <value...> | env set-blank <key> | env unset <key>';

export const env: Command = {
  kind: 'world',
  usage: USAGE,
  summary: 'set or clear environment variables (such as CRT_BASE_URL) for crt CLI and mcp server runs',
  run: async ([sub, key, ...rest], world) => {
    if (key === undefined || key.trim() === '') {
      return err(`usage: ${USAGE}`);
    }

    switch (sub) {
      case 'set': {
        if (rest.length === 0) return err(`usage: ${USAGE}`);
        world.env.set(key, rest.join(' '));
        return ok([`env ${key} set`]);
      }
      case 'set-blank': {
        world.env.set(key, '   ');
        return ok([`env ${key} set to blank`]);
      }
      case 'unset': {
        world.env.delete(key);
        return ok([`env ${key} unset`]);
      }
      default:
        return err(`usage: ${USAGE}`);
    }
  },
};
