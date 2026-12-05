'use strict';

/**
 * CallWell demo call — scripted conversation for the demo video.
 * Starts a local server (stub LLM, no Twilio account) and plays Margaret's
 * daily check-in: greeting, medication, then "I fell" -> live alert.
 *
 * Run: npm run demo
 * Output: timestamped transcript + the alert + dashboard URL.
 */

process.env.LLM_STUB = '1';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('../lib/store');
const { createApp } = require('../server');
const { MockRelayClient } = require('../test/mock-relay');

const SCRIPT = [
  { from: 'agent', note: 'CallWell dials Margaret (outbound daily check-in).' },
  { from: 'margaret', text: 'Hello? Who is this?' },
  { from: 'margaret', text: 'Oh, CallWell! I feel great today, I slept very well.' },
  { from: 'margaret', text: 'Yes, I took my medication this morning.' },
  { from: 'margaret', text: 'Oh no — I fell in the kitchen and I need help!' },
  { from: 'margaret', text: 'Thank you. Goodbye, talk tomorrow.' },
];

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'callwell-demo-'));
  const store = new Store(dataDir);
  store.upsertProfile('+15551111', {
    name: 'Margaret',
    meds: ['lisinopril 10mg (morning)'],
    routine: 'Tea at 8am, walk at 10am',
    emergencyContact: 'Daughter Ana (+62…) — SMS on alert',
  });
  const { httpServer } = createApp({ store, twilioClient: null });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = httpServer.address().port;

  console.log(`CallWell demo server: http://127.0.0.1:${port}  (dashboard: /)`);
  console.log('--- transcript ---');

  const client = new MockRelayClient(`ws://127.0.0.1:${port}/relay`);
  await client.connect();
  client.setup({ from: '+15551111', callSid: 'CA-demo' });

  for (const step of SCRIPT) {
    if (step.from === 'agent') {
      console.log(`[stage] ${step.note}`);
      continue;
    }
    console.log(`\nMargaret: ${step.text}`);
    const reply = await client.prompt(step.text);
    console.log(`CallWell: ${reply.trim()}`);
  }

  console.log('\n--- result ---');
  const alerts = store.listAlerts();
  console.log(`alerts: ${alerts.length} (level ${alerts[0] ? alerts[0].level : '—'}, reason: ${alerts[0] ? alerts[0].reason : '—'})`);
  console.log(`check-ins: ${store.listCheckins().length}, med logs: ${store.db.medLogs.length}`);
  console.log(`dashboard: http://127.0.0.1:${port}/`);

  client.close();
  httpServer.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
