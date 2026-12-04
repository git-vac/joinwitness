import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const absolute = path => fileURLToPath(new URL(path, import.meta.url));
const cli = absolute('../bin/joinwitness.js');
const replay = absolute('../examples/aws-workload-identity/replay.js');
const contract = absolute('../examples/aws-workload-identity/contract.json');
const baseline = absolute('../examples/aws-workload-identity/baseline.json');

function run(args, input) {
  const result = spawnSync(process.execPath, args, { input, encoding: 'utf8', cwd: tmpdir() });
  if (result.error) throw result.error;
  return result;
}

for (const [scenario, exitCode, verdict, passed, matches] of [
  ['consistent', 0, 'pass', 3, ['fixture-sts-ledger', 'fixture-sts-build', 'fixture-sts-build']],
  ['swapped', 1, 'regression', 1, ['fixture-sts-build', 'fixture-sts-ledger', 'fixture-sts-build']]
]) {
  test('AWS workload replay through the CLI: ' + scenario, () => {
    const generated = run([replay, scenario]);
    assert.equal(generated.status, 0, generated.stderr);
    assert.doesNotMatch(generated.stdout, /fixture-(ledger|build)-(access-key|session-token)|fixture-run-(ledger|build)/);
    const { Records: records } = JSON.parse(generated.stdout);
    assert.equal(records.length, 5);
    const denied = records.find(event => event.eventID === 'fixture-denied-ledger');
    assert.equal(denied.errorCode, 'AccessDenied');

    const checked = run([cli, 'check', '--contract', contract, '--baseline', baseline, '--candidate', '-', '--json'],
      generated.stdout);
    assert.equal(checked.status, exitCode, checked.stderr);
    const report = JSON.parse(checked.stdout);
    assert.equal(report.verdict, verdict);
    assert.equal(report.candidate.passed, passed);
    assert.deepEqual(report.candidate.cases.map(item => item.matches), matches.map(origin => [origin]));
    assert.deepEqual(report.candidate.cases.map(item => item.status),
      scenario === 'consistent' ? ['correct', 'correct', 'correct'] : ['wrong-origin', 'wrong-origin', 'correct']);
  });
}
