import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { collect, collectorVersion, verifyCollector } from './collector.js';
import { inspectExport, makeBatches } from './otlp.js';

const cli = fileURLToPath(new URL('../../bin/joinwitness.js', import.meta.url));
const fixture = fileURLToPath(new URL('fixtures/events.json', import.meta.url));
const contract = fileURLToPath(new URL('fixtures/contract.json', import.meta.url));
const correct = ['correct', 'correct', 'correctly-unlinked'];
const scenarios = [
  { name: 'passthrough', exposure: 'detected', attribution: 'pass', cases: correct },
  { name: 'broken-redaction', exposure: 'absent', attribution: 'regression',
    cases: ['wrong-origin', 'activity-key-missing', 'correctly-unlinked'] },
  { name: 'preserving-redaction', exposure: 'absent', attribution: 'pass', cases: correct }
];

function evaluateAttribution(baseline, events) {
  const checked = spawnSync(process.execPath, [
    cli, 'check', '--contract', contract, '--baseline', baseline, '--candidate', '-', '--json'
  ], { input: JSON.stringify(events), encoding: 'utf8', timeout: 10_000 });
  if (checked.error || ![0, 1].includes(checked.status)) {
    throw new Error('JoinWitness check could not score the export (' +
      (checked.error?.code ?? checked.status) + ')' + (checked.stderr ? '\n' + checked.stderr.trim() : ''));
  }
  const report = JSON.parse(checked.stdout);
  const { passed, total, cases } = report.candidate;
  return {
    status: report.verdict,
    passed, total,
    cases: cases.map(({ activity, expected, status, matches }) => ({ activity, expected, status, matches }))
  };
}

async function run(executable) {
  verifyCollector(executable);
  const { markers, events } = JSON.parse(await readFile(fixture, 'utf8'));
  const baseline = events.map(({ id, source, credential }) => ({ id, source, credential: markers[credential] }));
  const batches = makeBatches({ markers, events });
  const directory = await mkdtemp(join(tmpdir(), 'joinwitness-otel-'));
  const results = [];
  try {
    const baselinePath = join(directory, 'baseline.json');
    await writeFile(baselinePath, JSON.stringify(baseline));
    for (const scenario of scenarios) {
      try {
        const outputDirectory = join(directory, scenario.name);
        await mkdir(outputDirectory);
        const raw = await collect(executable, scenario.name, outputDirectory, batches);
        const { events: exported, exposure } = inspectExport(raw, baseline, markers);
        const attribution = evaluateAttribution(baselinePath, exported);
        const expectedOutcomesObserved = exposure.status === scenario.exposure &&
          (scenario.exposure === 'absent' || exposure.markers.length === Object.keys(markers).length) &&
          attribution.status === scenario.attribution && attribution.cases.length === scenario.cases.length &&
          attribution.cases.every((item, index) => item.status === scenario.cases[index]);
        results.push({ scenario: scenario.name, exportedEvents: exported.length, exposure, attribution, expectedOutcomesObserved });
      } catch (error) {
        throw new Error(scenario.name + ': ' + error.message);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  const expectedOutcomesObserved = results.every(result => result.expectedOutcomesObserved);
  console.log(JSON.stringify({ collector: 'otelcol-contrib', version: collectorVersion, scenarios: results, expectedOutcomesObserved }, null, 2));
  return expectedOutcomesObserved ? 0 : 1;
}

try {
  const { values } = parseArgs({ options: { collector: { type: 'string' } } });
  process.exitCode = await run(values.collector ? resolve(values.collector) : 'otelcol-contrib');
} catch (error) {
  console.error('Collector demo: ' + error.message);
  process.exitCode = 2;
}
