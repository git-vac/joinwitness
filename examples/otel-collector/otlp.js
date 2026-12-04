import { isRecord } from '../../lib/contract.js';

const attribute = (key, stringValue) => ({ key, value: { stringValue } });

export function makeBatches({ markers, events }) {
  return ['session-start', 'resource-access'].map(source => ({
    resourceLogs: [{
      resource: { attributes: [attribute('service.name', source)] },
      scopeLogs: [{
        scope: { name: 'joinwitness.replay' },
        logRecords: events.filter(event => event.source === source).map(event => {
          const attributes = [
            attribute('event.id', event.id),
            attribute('credential.id', markers[event.credential])
          ];
          if (event.legacyCredential) {
            attributes.push(attribute('legacy.credential.id', markers[event.legacyCredential]));
          }
          if (source === 'session-start') attributes.push(attribute('user.email', markers['session-email']));
          const body = source === 'session-start' ? 'Session started' : 'Read note: ' + markers['access-note'];
          return { attributes, body: { stringValue: body } };
        })
      }]
    }]
  }));
}

function list(value, label) {
  if (!Array.isArray(value) || !value.length) throw new Error(label + ' must be a nonempty array');
  return value;
}

function attributes(value, label) {
  const entries = new Map();
  for (const item of list(value, label)) {
    if (!isRecord(item) || typeof item.key !== 'string' || !isRecord(item.value) ||
        Object.keys(item.value).length !== 1 || entries.has(item.key) ||
        (Object.hasOwn(item.value, 'stringValue') && typeof item.value.stringValue !== 'string')) {
      throw new Error(label + ' has an invalid or duplicate attribute');
    }
    entries.set(item.key, item.value.stringValue);
  }
  return entries;
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' needs a nonempty string');
  return value;
}

export function inspectExport(text, baseline, markers) {
  if (!text.trim()) throw new Error('Collector export is empty');
  const markerEntries = Object.entries(markers);
  const found = new Set();
  function scan(text) {
    for (const [label, marker] of markerEntries) {
      if (text.includes(marker)) found.add(label);
    }
  }

  scan(text);
  const expected = new Map(baseline.map(event => [event.id, event.source]));
  const events = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const label = 'Collector export line ' + (index + 1);
    let batch;
    try {
      batch = JSON.parse(line, (key, value) => {
        scan(key);
        if (typeof value === 'string') scan(value);
        return value;
      });
    } catch {
      throw new Error(label + ' contains invalid JSON');
    }
    for (const group of list(batch?.resourceLogs, label + ' resourceLogs')) {
      const resource = attributes(group?.resource?.attributes, label + ' resource attributes');
      const source = requiredString(resource.get('service.name'), label + ' service.name');
      for (const scope of list(group.scopeLogs, label + ' scopeLogs')) {
        for (const log of list(scope?.logRecords, label + ' logRecords')) {
          const fields = attributes(log?.attributes, label + ' log attributes');
          const id = requiredString(fields.get('event.id'), label + ' event.id');
          if (expected.get(id) !== source) throw new Error(label + ' has an unexpected event ID or source');
          expected.delete(id);
          const credential = fields.get('credential.id');
          events.push({ id, source, credential: typeof credential === 'string' ? credential : undefined });
        }
      }
    }
  }
  if (expected.size) throw new Error('Collector export is incomplete (' + expected.size + ' missing events)');
  return {
    events,
    exposure: { status: found.size ? 'detected' : 'absent', markers: [...found].sort() }
  };
}

export function verifyOtlpResponse(text) {
  let response;
  try {
    response = JSON.parse(text);
  } catch {
    throw new Error('Collector returned invalid OTLP JSON');
  }
  if (!isRecord(response)) throw new Error('Collector returned an invalid OTLP response');
  if (!Object.hasOwn(response, 'partialSuccess')) return;
  const partial = response.partialSuccess;
  if (!isRecord(partial) || ![undefined, 0, '0'].includes(partial.rejectedLogRecords) ||
      (Object.hasOwn(partial, 'errorMessage') && partial.errorMessage !== '')) {
    throw new Error('Collector reported partial success for OTLP logs');
  }
}
