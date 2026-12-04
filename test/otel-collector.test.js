import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { collect } from '../examples/otel-collector/collector.js';
import { inspectExport, verifyOtlpResponse } from '../examples/otel-collector/otlp.js';

const demo = fileURLToPath(new URL('../examples/otel-collector/demo.js', import.meta.url));
const marker = 'JW_TEST_MARKER';
const markers = { example: marker };
const baseline = [
  { id: 's1', source: 'session-start', credential: 'original' },
  { id: 'r1', source: 'resource-access', credential: 'original' }
];

const attr = (key, stringValue) => ({ key, value: { stringValue } });

function log(id, attributes = []) {
  return { attributes: [attr('event.id', id), ...attributes] };
}

function group(source, ...logRecords) {
  return { resource: { attributes: [attr('service.name', source)] }, scopeLogs: [{ logRecords }] };
}

const batch = (...resourceLogs) => JSON.stringify({ resourceLogs });
const session = () => group('session-start', log('s1', [attr('credential.id', 'token')]));
const read = () => group('resource-access', log('r1', [attr('credential.id', 'token')]));
const inspect = text => inspectExport(text, baseline, markers);

test('adapts reordered OTLP JSONL batches and multiple resource groups', () => {
  const text = '\n' + batch(read()) + '\r\n' + batch(session()) + '\n';
  const expected = [
    { id: 'r1', source: 'resource-access', credential: 'token' },
    { id: 's1', source: 'session-start', credential: 'token' }
  ];
  assert.deepEqual(inspect(text), { events: expected, exposure: { status: 'absent', markers: [] } });
  assert.deepEqual(inspect(batch(read(), session())).events, expected);
});

test('finds markers in bodies, metadata and fields outside the attribution projection', () => {
  const needles = [
    group('resource-access', { ...log('r1'), body: { stringValue: 'Embedded ' + marker } }),
    { ...read(), resource: { attributes: [...read().resource.attributes, attr('metadata', marker)] } },
    group('resource-access', log('r1', [attr(marker, 'value')]))
  ];
  for (const resource of needles) {
    const text = batch(session(), resource).replace(marker, '\\u004aW_TEST_MARKER');
    const result = inspect(text);
    assert.deepEqual(result.exposure, { status: 'detected', markers: ['example'] });
    assert.doesNotMatch(JSON.stringify(result), new RegExp(marker));
  }
});

test('keeps missing and non-string join fields unusable for the string credential fixture', () => {
  for (const fields of [[], [{ key: 'credential.id', value: { intValue: '123' } }]]) {
    const result = inspect(batch(session(), group('resource-access', log('r1', fields))));
    assert.equal(result.events[1].credential, undefined);
  }
});

test('rejects empty or incomplete exports and same-count identity changes', () => {
  assert.throws(() => inspect(' \n'), /export is empty/);
  assert.throws(() => inspect(batch(session())), /incomplete \(1 missing events\)/);
  assert.throws(() => inspect(batch(session(), session())), /unexpected event ID or source/);
  assert.throws(() => inspect(batch(session(), group('resource-access', log('unknown')))), /unexpected event ID or source/);
  assert.throws(() => inspect(batch(session(), group('session-start', log('r1')))), /unexpected event ID or source/);
  assert.throws(() => inspect(batch(session(), read(), read())), /unexpected event ID or source/);
});

test('rejects malformed or truncated exports even after receiving all expected IDs', () => {
  const complete = batch(session(), read());
  assert.throws(() => inspect(complete + '\n{"private":"' + marker), error => {
    assert.equal(error.message, 'Collector export line 2 contains invalid JSON');
    return true;
  });
  assert.throws(() => inspect(complete + '\n' + batch({ ...session(), scopeLogs: [{}] })), /logRecords/);
  for (const field of [attr('event.id', 'r2'), attr('credential.id', 123)]) {
    const invalid = batch(session(), group('resource-access', log('r1', [field])));
    assert.throws(() => inspect(invalid), /invalid or duplicate attribute/);
  }
});

test('rejects partial, malformed and empty OTLP acknowledgements', () => {
  verifyOtlpResponse('{}');
  verifyOtlpResponse('{"partialSuccess":{"rejectedLogRecords":"0"}}');
  for (const response of ['', '{', '[]', '{"partialSuccess":null}',
    '{"partialSuccess":{"rejectedLogRecords":"1"}}', '{"partialSuccess":{"errorMessage":"warning"}}']) {
    assert.throws(() => verifyOtlpResponse(response), /Collector returned|Collector reported/);
  }
});

test('demo exits with a technical failure for a missing Collector or wrong version', () => {
  for (const [executable, diagnostic] of [
    [join(demo, 'not-a-binary'), /Cannot run otelcol-contrib/],
    [process.execPath, /Expected otelcol-contrib version/]
  ]) {
    const result = spawnSync(process.execPath, [demo, '--collector', executable], { encoding: 'utf8' });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, diagnostic);
    assert.equal(result.stdout, '');
  }
});

test('Collector driver rejects a child that exits before startup', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'joinwitness-test-'));
  try {
    await assert.rejects(collect(process.execPath, 'passthrough', directory, []), /Collector exited before export/);
  } finally {
    await rmdir(directory);
  }
});
