// Rebuild the unmerged three-selector baseline in a disposable directory.
// This variant is for constraint counts and witness comparisons only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cache } from '../parameters.mjs';
import { vectors } from '../checks.mjs';

export async function compareMasks(report, bind) {
  const tmp = mkdtempSync(cache + '/masks-');
  try {
    const path = 'circuits/v03/';
    copyFileSync(path + 'Binding.circom', tmp + '/Binding.circom');
    copyFileSync(path + 'PrivateAdmission.circom', tmp + '/Separate.circom');
    let source = readFileSync(path + 'Eligibility.circom', 'utf8');
    for (const [from, to] of [
      ['signal versionFlags[32];', 'signal versionFlags[32];\n    signal claims[32];\n    signal revoked[2];'],
      ['status[65 + j] + status[97 + j];', 'status[65 + j];\n        claims[j] <== status[97 + j];'],
      ['badVersion[k] === 0;', 'badVersion[k] === 0;\n        revoked[k] <== Select32()(claims, slotBits[k]);\n        revoked[k] === 0;'],
    ]) {
      assert.equal(source.split(from).length, 2, 'Check the mask baseline against the new circuit');
      source = source.replace(from, to);
    }
    writeFileSync(tmp + '/Eligibility.circom', source);
    const { compileFlags } = report.artifacts.inputs;
    const log = execFileSync('tools/v03/node_modules/.bin/circom2',
      [tmp + '/Separate.circom', ...compileFlags, '--output', tmp], { encoding: 'utf8' });
    const counts = [...log.matchAll(/(?:non-)?linear constraints: (\d+)/g)];
    assert.equal(counts.length, 2);
    const separate = counts.reduce((n, m) => n + Number(m[1]), 0);
    const combined = report.artifacts.circuits.PrivateAdmission.o2;
    const build = createRequire(import.meta.url)(tmp + '/Separate_js/witness_calculator.js');
    const calc = await build(readFileSync(tmp + '/Separate_js/Separate.wasm'));
    const baseline = { witness: async input => (await calc.calculateWitness(input, true)).slice(1, 10) };
    assert.deepEqual(await vectors(bind, baseline), report.vectors);
    report.masks = { separate, combined, saved: separate - combined, pairedVectors: report.vectors.admissions };
    console.log('O2 mask selectors, separate vs combined:', separate, combined);
    return baseline;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
