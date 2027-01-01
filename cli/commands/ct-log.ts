import { err, ok, type Result } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const USAGE =
  'ct-log requests | ct-log empty-body <query> | ct-log raw-body <query> <body...> | ct-log cert-empty-body <id> | ct-log cert-raw-body <id> <body...> | ct-log fail-next <network|timeout|http> ...';

const parsePositiveInt = (raw: string | undefined, fallback: number): Result<number, string> => {
  if (raw === undefined) return ok(fallback);
  if (!/^\d+$/.test(raw)) return err(`not a positive integer: "${raw}"`);
  const value = Number(raw);
  if (value <= 0) return err(`not a positive integer: "${raw}"`);
  return ok(value);
};

const pluralRequests = (count: number): string => `${count} ${count === 1 ? 'request' : 'requests'}`;

export const ctLog: Command = {
  kind: 'world',
  usage: USAGE,
  summary: 'inspect recorded CT Log API requests or configure mock responses and faults',
  run: async ([sub, ...rest], world) => {
    switch (sub) {
      case 'requests': {
        const recorded = world.ctLogApi.requests();
        return ok(recorded.length === 0 ? ['no requests'] : recorded);
      }
      case 'empty-body': {
        const query = rest[0];
        if (query === undefined || query.trim() === '') {
          return err(`usage: ${USAGE}`);
        }
        world.ctLogApi.setEmptyBody(query);
        return ok([`ct-log will return an empty body for ${query}`]);
      }
      case 'raw-body': {
        const [query, ...bodyParts] = rest;
        if (query === undefined || query.trim() === '' || bodyParts.length === 0) {
          return err(`usage: ${USAGE}`);
        }
        world.ctLogApi.setRawBody(query, bodyParts.join(' '));
        return ok([`ct-log will return a raw body for ${query}`]);
      }
      case 'cert-empty-body': {
        const id = rest[0];
        if (id === undefined || id.trim() === '') {
          return err(`usage: ${USAGE}`);
        }
        world.ctLogApi.setCertEmptyBody(id);
        return ok([`ct-log will return an empty certificate body for ${id}`]);
      }
      case 'cert-raw-body': {
        const [id, ...bodyParts] = rest;
        if (id === undefined || id.trim() === '' || bodyParts.length === 0) {
          return err(`usage: ${USAGE}`);
        }
        world.ctLogApi.setCertRawBody(id, bodyParts.join(' ').replace(/\\n/g, '\n'));
        return ok([`ct-log will return a raw certificate body for ${id}`]);
      }
      case 'fail-next': {
        const [kind, arg1, arg2] = rest;
        if (kind === 'network') {
          const count = parsePositiveInt(arg1, 1);
          if (!count.ok) return err(count.error);
          world.ctLogApi.failNext({ kind: 'network', message: 'simulated network failure' }, count.value);
          return ok([`ct-log will fail the next ${pluralRequests(count.value)} with network error`]);
        }
        if (kind === 'timeout') {
          const count = parsePositiveInt(arg1, 1);
          if (!count.ok) return err(count.error);
          world.ctLogApi.failNext({ kind: 'timeout' }, count.value);
          return ok([`ct-log will fail the next ${pluralRequests(count.value)} with timeout`]);
        }
        if (kind === 'http') {
          const status = parsePositiveInt(arg1, 0);
          if (!status.ok || arg1 === undefined) return err(`usage: ${USAGE}`);
          const count = parsePositiveInt(arg2, 1);
          if (!count.ok) return err(count.error);
          world.ctLogApi.failNext({ kind: 'http', status: status.value }, count.value);
          return ok([`ct-log will fail the next ${pluralRequests(count.value)} with HTTP ${status.value}`]);
        }
        return err(`usage: ${USAGE}`);
      }
      default:
        return err(`usage: ${USAGE}`);
    }
  },
};
