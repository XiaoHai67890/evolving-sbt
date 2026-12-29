// Local test parameters only. No external RPC or downloaded ceremony.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

export const cache = resolve('cache/v03-m2');
export function snark(...args) {
  execFileSync('tools/v03/m2/node_modules/.bin/snarkjs', args, { stdio: ['ignore', 'ignore', 'inherit'] });
}

export function parameters() {
  mkdirSync(cache, { recursive: true });
  if (process.env.M2_PTAU) return resolve(process.env.M2_PTAU);
  const ptau = cache + '/dev-15.ptau';
  if (existsSync(ptau)) return ptau;
  console.log('Preparing local-only BN254 power 15 parameters. First run can take several minutes.');
  const temp = mkdtempSync(cache + '/phase1-');
  try {
    snark('powersoftau', 'new', 'bn128', '15', temp + '/initial');
    snark('powersoftau', 'contribute', temp + '/initial', temp + '/contributed',
      '-e=' + randomBytes(48).toString('hex'));
    snark('powersoftau', 'prepare', 'phase2', temp + '/contributed', temp + '/ready');
    renameSync(temp + '/ready', ptau);
    return ptau;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
