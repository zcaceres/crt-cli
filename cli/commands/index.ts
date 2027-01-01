import type { Command } from '../command.ts';
import { findSubdomains, lookupCertificate, searchCertificates } from './certificates.ts';
import { clock } from './clock.ts';
import { crt } from './crt.ts';
import { ctLog } from './ct-log.ts';
import { env } from './env.ts';
import { libCommand } from './lib.ts';
import { mcp } from './mcp.ts';
import { packaging } from './packaging.ts';

/**
 * Every harness command, by the name you type. Each context's domain commands live in `./<context>.ts`, and each
 * external system's world commands in `./<system>.ts`. `help` and `reset` belong to the session.
 */
export const commands: Readonly<Record<string, Command>> = {
  'search-certificates': searchCertificates,
  'find-subdomains': findSubdomains,
  'lookup-certificate': lookupCertificate,
  crt,
  lib: libCommand,
  mcp,
  packaging,
  clock,
  'ct-log': ctLog,
  env,
};
