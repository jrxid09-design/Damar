'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createCyberActions } = require('../src/core-host/cyber-actions.cjs');

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'damar-cyber-actions-'));
}
function mockExec(handler) {
  return (file, args, opts, cb) => {
    try {
      const out = handler(file, args, opts) || '';
      cb(null, out, '');
    } catch (e) { cb(e, '', e.message); }
  };
}

test('cyber actions: target publik tanpa izin ditolak, lab dan target berizin diterima', async () => {
  const root = tmpRoot();
  const actions = createCyberActions({ root, platform: 'linux' });
  await assert.rejects(
    () => actions.execute({ action: 'target-save', host: '203.0.113.10' }),
    e => e.code === 'TARGET_TANPA_IZIN',
  );
  const lab = await actions.execute({ action: 'target-save', host: '127.0.0.1', name: 'Lab lokal' });
  assert.equal(lab.result.lab, true);
  const authorized = await actions.execute({
    action: 'target-save', host: '203.0.113.10',
    ownerAttestation: true, authorizationRef: 'izin-tertulis-owner-001',
  });
  assert.equal(authorized.result.lab, false);
  await assert.rejects(
    () => actions.execute({ action: 'attack-simulation', targetId: authorized.result.id, port: 80, confirm: true }),
    e => e.code === 'SIMULASI_HANYA_LAB',
  );
  assert.ok(actions.readJournal(10).length >= 4, 'semua aksi dan penolakan terjurnal');
});

test('cyber actions: karantina dan pulih berkas nyata dengan hash', async () => {
  const root = tmpRoot();
  const actions = createCyberActions({ root, platform: 'linux' });
  const file = path.join(root, 'sample.bin');
  fs.writeFileSync(file, 'MZ powershell downloadstring http://203.0.113.9/x');
  await assert.rejects(
    () => actions.execute({ action: 'quarantine-file', path: file }),
    e => e.code === 'KONFIRMASI_OWNER_WAJIB',
  );
  const q = await actions.execute({ action: 'quarantine-file', path: file, confirm: true });
  assert.equal(fs.existsSync(file), false);
  assert.match(q.result.sha256, /^[a-f0-9]{64}$/);
  const validation = await actions.execute({ action: 'sandbox-validate', quarantineId: q.result.id });
  assert.equal(validation.result.executed, false);
  assert.ok(validation.result.indicators.length >= 2);
  const restored = await actions.execute({ action: 'quarantine-restore', id: q.result.id, confirm: true });
  assert.equal(restored.result.status, 'restored');
  assert.equal(fs.existsSync(file), true);
});

test('cyber actions: scan dan simulasi hanya lab loopback terukur', async () => {
  const root = tmpRoot();
  const actions = createCyberActions({ root, platform: 'linux' });
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', server: 'Lab/1.0' });
    res.end('ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const scan = await actions.execute({ action: 'vuln-scan', host: '127.0.0.1', ports: [port] });
    assert.equal(scan.result.openPorts.length, 1);
    assert.ok(scan.result.findings.some(f => /Header keamanan hilang/.test(f.title)));
    const sim = await actions.execute({
      action: 'attack-simulation', host: '127.0.0.1', port, count: 12, concurrency: 3, confirm: true,
    });
    assert.equal(sim.result.sent, 12);
    assert.equal(sim.result.success, 12);
    assert.equal(sim.result.errors, 0);
    const sandbox = await actions.execute({ action: 'sandbox-validate' });
    assert.equal(sandbox.result.mode, 'isolated-loopback-lab');
    assert.equal(sandbox.result.detectedOpenPort, true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('cyber actions: firewall memakai helper elevated dan memvalidasi IP lokal', async () => {
  const root = tmpRoot();
  let launchScript = '';
  const actions = createCyberActions({
    root,
    platform: 'win32',
    helperScript: 'C:\\Damar\\cyber-firewall-helper.ps1',
    execFileImpl: mockExec((file, args) => {
      launchScript = args[args.length - 1];
      const resultMatch = launchScript.match(/-ResultFile',('(?:[^']|'')+')/);
      assert.ok(resultMatch, 'result file diteruskan ke helper');
      const resultFile = resultMatch[1].slice(1, -1).replace(/''/g, "'");
      fs.writeFileSync(resultFile, JSON.stringify({
        ok: true, action: 'block', ip: '203.0.113.10',
        rules: ['DAMAR-BLOCK-203-0-113-10-IN', 'DAMAR-BLOCK-203-0-113-10-OUT'],
        changed: ['DAMAR-BLOCK-203-0-113-10-IN', 'DAMAR-BLOCK-203-0-113-10-OUT'],
        verifiedRules: ['DAMAR-BLOCK-203-0-113-10-IN', 'DAMAR-BLOCK-203-0-113-10-OUT'],
      }));
      return '';
    }),
  });
  await assert.rejects(
    () => actions.execute({ action: 'firewall-block', ip: '127.0.0.1', confirm: true }),
    e => e.code === 'IP_LOKAL_DILINDUNGI',
  );
  const blocked = await actions.execute({ action: 'firewall-block', ip: '203.0.113.10', confirm: true });
  assert.equal(blocked.result.ok, true);
  assert.match(launchScript, /Start-Process/);
  assert.match(launchScript, /-Verb RunAs/);
});

test('cyber actions: state Windows memetakan koneksi, listener, aset, dan aturan Damar', async () => {
  const root = tmpRoot();
  const snapshot = {
    connections: [{ protocol: 'TCP', state: 'Established', localAddress: '192.168.1.6', localPort: 50000, remoteAddress: '203.0.113.10', remotePort: 443, pid: 1234, process: 'browser.exe' }],
    listeners: [{ protocol: 'TCP', state: 'Listen', localAddress: '0.0.0.0', localPort: 3389, remoteAddress: '0.0.0.0', remotePort: 0, pid: 2345, process: 'svchost.exe' }],
    firewallRules: [{ name: 'DAMAR-BLOCK-203-0-113-10-IN', direction: 'Inbound', action: 'Block', enabled: 'True', remoteAddress: ['203.0.113.10'] }],
    processes: [],
  };
  const actions = createCyberActions({
    root,
    platform: 'win32',
    execFileImpl: mockExec(() => JSON.stringify(snapshot)),
  });
  const state = await actions.execute({ action: 'state', fresh: true });
  assert.equal(state.result.connections.length, 1);
  assert.equal(state.result.assets[0].ports[0].risky, 'RDP terekspos');
  assert.equal(state.result.firewallRules.length, 1);
});

test('cyber actions: forensik mengawetkan bukti, investigasi memperkaya indikator, takedown draft', async () => {
  const root = tmpRoot();
  const actions = createCyberActions({
    root,
    platform: 'linux',
    dnsImpl: {
      resolve4: async () => ['203.0.113.20'],
      resolve6: async () => [],
      resolveMx: async () => [{ exchange: 'mail.example.test', priority: 10 }],
      resolveNs: async () => ['ns1.example.test'],
      resolveTxt: async name => name.includes('origin.asn.cymru.com')
        ? [['64500 | 203.0.113.0/24 | ID | apnic | 2026-01-01']]
        : [['v=spf1 -all']],
      resolveCname: async () => { throw Error('no cname'); },
      reverse: async () => ['host.example.test'],
    },
    fetchImpl: async url => ({
      ok: true,
      json: async () => String(url).includes('crt.sh')
        ? [{ name_value: 'example.test\nlogin.example.test' }]
        : {
            handle: 'EXAMPLE-TEST', ldhName: 'example.test', status: ['active'],
            entities: [{ handle: 'ABUSE', roles: ['abuse'], vcardArray: ['vcard', [['fn', {}, 'text', 'Abuse Desk'], ['email', {}, 'text', 'abuse@example.test']]] }],
            events: [],
          },
    }),
  });
  const file = path.join(root, 'evidence-sample.bin');
  fs.writeFileSync(file, 'sample');
  const bundle = await actions.execute({
    action: 'forensic-capture', label: 'Insiden uji', path: file,
    notes: 'Koneksi dari 203.0.113.20 ke login.example.test',
    connection: { remoteAddress: '203.0.113.20', remotePort: 443, pid: 1234 },
  });
  assert.match(bundle.result.sha256, /^[a-f0-9]{64}$/);
  assert.ok(bundle.result.indicators.includes('203.0.113.20'));
  assert.ok(bundle.result.timeline.length >= 2);
  const investigation = await actions.execute({
    action: 'investigate-indicator', indicator: 'login.example.test', evidenceId: bundle.result.id,
  });
  assert.equal(investigation.result.asn.asn, 'AS64500');
  assert.ok(investigation.result.passiveDns.names.includes('login.example.test'));
  assert.ok(investigation.result.clusters.some(c => c.key === 'asn:AS64500'));
  assert.match(investigation.result.attribution.limits.join(' '), /VPN, Tor, proxy/);
  const takedown = await actions.execute({ action: 'takedown-package', evidenceId: bundle.result.id });
  assert.equal(takedown.result.status, 'draft-belum-dikirim');
  assert.equal(takedown.result.abuseContacts[0].email, 'abuse@example.test');
  assert.equal(fs.existsSync(takedown.result.file), true);
});

test('cyber actions: honeypot hanya jaringan owner dan mencatat hit', async () => {
  const root = tmpRoot();
  const actions = createCyberActions({ root, platform: 'linux' });
  await assert.rejects(
    () => actions.execute({ action: 'honeypot-start', bindAddress: '203.0.113.30', confirm: true }),
    e => e.code === 'HONEYPOT_HANYA_JARINGAN_OWNER',
  );
  const hp = await actions.execute({ action: 'honeypot-start', bindAddress: '127.0.0.1', durationMs: 60000, confirm: true });
  const net = require('node:net');
  await new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: hp.result.port }, () => {
      socket.end('GET /probe HTTP/1.0\r\n\r\n');
    });
    socket.once('error', reject);
    socket.once('close', resolve);
    socket.resume();
  });
  await new Promise(resolve => setTimeout(resolve, 100));
  const stopped = await actions.execute({ action: 'honeypot-stop', id: hp.result.id, confirm: true });
  assert.equal(stopped.result.hits.length, 1);
  assert.match(stopped.result.hits[0].sha256, /^[a-f0-9]{64}$/);
});
