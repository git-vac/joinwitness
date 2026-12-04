import { createHmac } from 'node:crypto';
import { readEvents } from '../../lib/input.js';

function redact(event, key) {
  const { eventID, eventTime, eventSource, eventName, eventCategory, requestID, errorCode } = event;
  const retained = { eventID, eventTime, eventSource, eventName, eventCategory, requestID, errorCode };
  function token(value) {
    return typeof value === 'string' && value.trim()
      ? createHmac('sha256', key).update(value).digest('hex')
      : undefined;
  }
  if (eventSource === 'sts.amazonaws.com' && eventName === 'AssumeRoleWithWebIdentity') {
    return {
      ...retained,
      responseElements: { credentials: { accessKeyId: token(event.responseElements?.credentials?.accessKeyId) } }
    };
  }
  if (eventSource === 's3.amazonaws.com' && eventName === 'GetObject') {
    return {
      ...retained,
      userIdentity: { type: event.userIdentity?.type, accessKeyId: token(event.userIdentity?.accessKeyId) }
    };
  }
  throw new Error('Replay requires only AssumeRoleWithWebIdentity and GetObject records');
}

function replay([scenario, baseline, ...rest]) {
  if (!['consistent', 'swapped'].includes(scenario) || rest.length || (baseline && scenario !== 'consistent')) {
    throw new Error('Use replay.js consistent [baseline-file] or replay.js swapped');
  }
  const key = baseline ? process.env.JOINWITNESS_REDACTION_KEY : 'joinwitness-public-fixture-key';
  if (!key) throw new Error('Set JOINWITNESS_REDACTION_KEY for a custom baseline');
  const records = readEvents(baseline ?? new URL('baseline.json', import.meta.url), 'baseline')
    .map(event => redact(event, key));
  if (scenario === 'swapped') {
    const ledger = records.find(event => event.eventID === 'fixture-read-ledger').userIdentity;
    const build = records.find(event => event.eventID === 'fixture-read-build').userIdentity;
    [ledger.accessKeyId, build.accessKeyId] = [build.accessKeyId, ledger.accessKeyId];
  }
  console.log(JSON.stringify({ Records: records }, null, 2));
}

try {
  replay(process.argv.slice(2));
} catch (error) {
  console.error('AWS workload replay: ' + error.message);
  process.exitCode = 2;
}
