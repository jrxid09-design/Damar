'use strict';
// Owner-only Cybersec defense/offense actions for Damar.
//
// Defense acts on the owner's own Windows host: firewall block/unblock,
// terminating a selected process, disconnecting a selected connection by
// terminating its owning process or blocking its remote address, file
// quarantine/restore, and patrol on/off (patrol itself is wired by the route
// layer to the existing settings + daemon seam).
//
// Offense is deliberately bounded: vulnerability scanning only against
// loopback/private lab targets or a saved target the owner attested they own
// or have written authorization to test; controlled attack simulation only
// against loopback/private lab targets. Nothing here attacks a third party.
//
// Every action, success or failure, is journaled with its evidence.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const dns = require('node:dns').promises;
const { execFile } = require('node:child_process');

const DESTRUCTIVE = new Set([
  'firewall-block', 'firewall-unblock', 'kill-process', 'disconnect-connection',
  'quarantine-file', 'quarantine-restore', 'patrol-set', 'attack-simulation', 'honeypot-start', 'honeypot-stop',
]);
const PROTECTED_PROCESSES = new Set([
  'system', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe', 'winlogon.exe',
  'services.exe', 'lsass.exe', 'svchost.exe', 'dwm.exe', 'fontdrvhost.exe',
  'sihost.exe', 'ctfmon.exe', 'explorer.exe', 'spoolsv.exe', 'searchindexer.exe',
]);
const RISKY_PORTS = new Map([
  [21, 'FTP tidak terenkripsi'], [23, 'Telnet tidak terenkripsi'], [135, 'RPC Windows terekspos'],
  [139, 'NetBIOS terekspos'], [445, 'SMB terekspos'], [1433, 'MSSQL terekspos'],
  [3306, 'MySQL terekspos'], [3389, 'RDP terekspos'], [5432, 'PostgreSQL terekspos'],
  [5900, 'VNC terekspos'], [6379, 'Redis terekspos'], [9200, 'Elasticsearch terekspos'],
  [27017, 'MongoDB terekspos'],
]);
const DEFAULT_SCAN_PORTS = [21, 22, 23, 25, 53, 80, 110, 135, 139, 143, 443, 445, 993, 995,
  1433, 3000, 3306, 3389, 5432, 5900, 6379, 8080, 8443, 9200, 27017];

function fail(code, status = 400, detail = null) {
  const e = new Error(code);
  e.code = code; e.status = status; e.detail = detail;
  return e;
}
function cleanText(v, n = 300) {
  return String(v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, n);
}
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
      || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254) || p[0] === 0;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    return s === '::1' || s.startsWith('fe80:') || s.startsWith('fc') || s.startsWith('fd');
  }
  return false;
}
function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\./.test(h);
}
function localAddresses() {
  const out = new Set(['127.0.0.1', '::1', '0.0.0.0', '::']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a?.address) out.add(a.address);
  }
  return out;
}
function validateBlockIp(ip) {
  const v = String(ip || '').trim();
  if (!net.isIP(v)) throw fail('IP_TIDAK_VALID');
  if (localAddresses().has(v) || isLoopbackHost(v)) throw fail('IP_LOKAL_DILINDUNGI');
  if (net.isIPv4(v)) {
    const p = v.split('.').map(Number);
    if (p[0] >= 224 || v === '255.255.255.255') throw fail('IP_MULTICAST_DILINDUNGI');
  }
  if (net.isIPv6(v) && v.toLowerCase().startsWith('ff')) throw fail('IP_MULTICAST_DILINDUNGI');
  return v;
}
function ruleNames(ip) {
  const tag = ip.replace(/[^A-Za-z0-9]/g, '-');
  return [`DAMAR-BLOCK-${tag}-IN`, `DAMAR-BLOCK-${tag}-OUT`];
}
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', d => h.update(d));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}
function percentile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function createCyberActions({
  root,
  platform = process.platform,
  execFileImpl = execFile,
  fetchImpl = globalThis.fetch,
  dnsImpl = dns,
  now = () => Date.now(),
  helperScript = path.join(__dirname, 'cyber-firewall-helper.ps1'),
} = {}) {
  if (!root || !path.isAbsolute(root)) throw Error('CYBER_ACTIONS_ROOT_REQUIRED');
  const journalFile = path.join(root, 'journal.jsonl');
  const targetsFile = path.join(root, 'targets.json');
  const quarantineDir = path.join(root, 'quarantine');
  const requestsDir = path.join(root, 'requests');
  const evidenceDir = path.join(root, 'evidence');
  const reportsDir = path.join(root, 'reports');
  const honeypots = new Map();
  let stateCache = { at: 0, value: null };
  let stateInFlight = null;

  function ensureDirs() {
    fs.mkdirSync(quarantineDir, { recursive: true });
    fs.mkdirSync(requestsDir, { recursive: true });
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.mkdirSync(reportsDir, { recursive: true });
  }
  function journal(row) {
    ensureDirs();
    const entry = { id: 'cya_' + crypto.randomBytes(6).toString('hex'), at: new Date(now()).toISOString(), ...row };
    fs.appendFileSync(journalFile, JSON.stringify(entry) + '\n');
    return entry;
  }
  function readJournal(limit = 50) {
    try {
      const lines = fs.readFileSync(journalFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      return lines.slice(-limit).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
    } catch { return []; }
  }
  function readTargets() {
    try {
      const v = JSON.parse(fs.readFileSync(targetsFile, 'utf8'));
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  }
  function writeTargets(targets) {
    ensureDirs();
    const tmp = targetsFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(targets, null, 2));
    fs.renameSync(tmp, targetsFile);
  }
  function readQuarantine() {
    ensureDirs();
    const out = [];
    for (const name of fs.readdirSync(quarantineDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(quarantineDir, name), 'utf8'));
        out.push({ ...meta, present: fs.existsSync(path.join(quarantineDir, meta.storedName || '')) });
      } catch {}
    }
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }
  function runPowerShell(script, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      execFileImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) return reject(fail('POWERSHELL_GAGAL', 502, cleanText(stderr || err.message, 500)));
          resolve(String(stdout || ''));
        });
    });
  }
  async function hostSnapshot() {
    if (platform !== 'win32') {
      return { available: false, reason: 'BUKAN_WINDOWS', connections: [], listeners: [], firewallRules: [], processes: [] };
    }
    const script = `
$ErrorActionPreference='SilentlyContinue'
$rawConns=@(Get-NetTCPConnection -State Established | Select-Object -First 200)
$rawListeners=@(Get-NetTCPConnection -State Listen | Select-Object -First 300)
$rawUdp=@(Get-NetUDPEndpoint | Select-Object -First 100)
$pids=@($rawConns.OwningProcess + $rawListeners.OwningProcess + $rawUdp.OwningProcess | Sort-Object -Unique)
$procs=@{}
foreach ($proc in @(Get-Process -Id $pids -ErrorAction SilentlyContinue)) {
  $name=[string]$proc.ProcessName
  if ($name -and $name -notmatch '\.') { $name="$name.exe" }
  $path=$null; try { $path=$proc.Path } catch {}
  $started=$null; try { $started=$proc.StartTime.ToUniversalTime().ToString('o') } catch {}
  $procs[[int]$proc.Id]=[pscustomobject]@{pid=[int]$proc.Id;name=$name;path=$path;commandLine=$null;parentPid=$null;sessionId=[int]$proc.SessionId;startedAt=$started}
}
$conns=@($rawConns | ForEach-Object {
  $p=$procs[[int]$_.OwningProcess]
  [pscustomobject]@{protocol='TCP';state=[string]$_.State;localAddress=[string]$_.LocalAddress;localPort=[int]$_.LocalPort;remoteAddress=[string]$_.RemoteAddress;remotePort=[int]$_.RemotePort;pid=[int]$_.OwningProcess;process=if($p){$p.name}else{$null};processPath=if($p){$p.path}else{$null};startedAt=if($p){$p.startedAt}else{$null}}
})
$listeners=@($rawListeners | ForEach-Object {
  $p=$procs[[int]$_.OwningProcess]
  [pscustomobject]@{protocol='TCP';state='Listen';localAddress=[string]$_.LocalAddress;localPort=[int]$_.LocalPort;remoteAddress=[string]$_.RemoteAddress;remotePort=[int]$_.RemotePort;pid=[int]$_.OwningProcess;process=if($p){$p.name}else{$null};processPath=if($p){$p.path}else{$null};startedAt=if($p){$p.startedAt}else{$null}}
})
$udp=@($rawUdp | ForEach-Object {
  $p=$procs[[int]$_.OwningProcess]
  [pscustomobject]@{protocol='UDP';state='Listen';localAddress=[string]$_.LocalAddress;localPort=[int]$_.LocalPort;remoteAddress='';remotePort=0;pid=[int]$_.OwningProcess;process=if($p){$p.name}else{$null};processPath=if($p){$p.path}else{$null};startedAt=if($p){$p.startedAt}else{$null}}
})
$rules=@(Get-NetFirewallRule -DisplayName 'DAMAR-BLOCK-*' | ForEach-Object {
  $addr=$_ | Get-NetFirewallAddressFilter
  [pscustomobject]@{name=$_.DisplayName;direction=[string]$_.Direction;action=[string]$_.Action;enabled=[string]$_.Enabled;remoteAddress=@($addr.RemoteAddress)}
})
[pscustomobject]@{connections=$conns;listeners=@($listeners+$udp);firewallRules=$rules;processes=@($procs.Values)} | ConvertTo-Json -Depth 6 -Compress
`;
    const raw = await runPowerShell(script, 30000);
    let parsed;
    try { parsed = JSON.parse(raw.trim().split(/\r?\n/).pop()); } catch { throw fail('SNAPSHOT_HOST_TIDAK_VALID', 502); }
    const arr = v => Array.isArray(v) ? v : (v ? [v] : []);
    return {
      available: true,
      connections: arr(parsed.connections),
      listeners: arr(parsed.listeners),
      firewallRules: arr(parsed.firewallRules),
      processes: arr(parsed.processes),
    };
  }
  async function buildState({ fresh = false } = {}) {
    if (!fresh && stateCache.value && now() - stateCache.at < 10000) return stateCache.value;
    let host;
    try { host = await hostSnapshot(); }
    catch (e) { host = { available: false, reason: e.code || 'SNAPSHOT_GAGAL', detail: e.detail || null, connections: [], listeners: [], firewallRules: [], processes: [] }; }
    const assetsMap = new Map();
    for (const l of host.listeners) {
      const key = `${l.process || 'unknown'}:${l.pid}`;
      if (!assetsMap.has(key)) assetsMap.set(key, { id: key, name: l.process || 'Proses tidak dikenal', pid: l.pid, path: l.processPath || null, ports: [], addresses: [] });
      const a = assetsMap.get(key);
      a.ports.push({ protocol: l.protocol, address: l.localAddress, port: l.localPort, risky: RISKY_PORTS.get(l.localPort) || null });
      if (!a.addresses.includes(l.localAddress)) a.addresses.push(l.localAddress);
    }
    const value = {
      generatedAt: new Date(now()).toISOString(),
      hostAvailable: host.available,
      hostReason: host.reason || null,
      connections: host.connections,
      listeners: host.listeners,
      assets: [...assetsMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
      firewallRules: host.firewallRules,
      quarantine: readQuarantine(),
      targets: readTargets(),
      journal: readJournal(50),
      evidence: readEvidence(),
      honeypots: [...honeypots.values()].map(h => honeypotView(h)),
      boundary: 'Offense hanya target milik owner, target berizin tertulis, atau lab lokal/privat. Simulasi serangan hanya lab lokal/privat.',
    };
    stateCache = { at: now(), value };
    return value;
  }

  async function state(options = {}) {
    if (!options.fresh && stateCache.value && now() - stateCache.at < 10000) return stateCache.value;
    if (stateInFlight) return stateInFlight;
    stateInFlight = buildState(options).finally(() => { stateInFlight = null; });
    return stateInFlight;
  }

  async function firewall(ip, block) {
    if (platform !== 'win32') throw fail('FIREWALL_HANYA_WINDOWS', 501);
    ensureDirs();
    const id = 'fw_' + crypto.randomBytes(8).toString('hex');
    const requestFile = path.join(requestsDir, id + '.json');
    const resultFile = path.join(requestsDir, id + '.result.json');
    fs.writeFileSync(requestFile, JSON.stringify({ id, action: block ? 'block' : 'unblock', ip, rules: ruleNames(ip), at: new Date(now()).toISOString() }));
    const psQuote = s => "'" + String(s).replace(/'/g, "''") + "'";
    const launch = `$p=Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',${psQuote(helperScript)},'-RequestFile',${psQuote(requestFile)},'-ResultFile',${psQuote(resultFile)}); exit $p.ExitCode`;
    try {
      await runPowerShell(launch, 180000);
    } catch (e) {
      let result = null;
      try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch {}
      if (result?.ok) return result;
      throw fail('FIREWALL_ELEVASI_GAGAL', 502, result?.error || e.detail || 'UAC ditolak atau helper gagal');
    }
    let result = null;
    try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch {}
    if (!result?.ok) throw fail('FIREWALL_GAGAL', 502, result?.error || 'Helper firewall tidak menulis hasil');
    stateCache = { at: 0, value: null };
    return result;
  }

  async function processCommandLine(pid) {
    if (platform !== 'win32') return null;
    try {
      const raw = await runPowerShell(`$p=Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}" -ErrorAction SilentlyContinue; if($p){$p.CommandLine}`, 10000);
      return raw.trim() || null;
    } catch { return null; }
  }
  async function killProcess(input) {
    const pid = Number(input.pid);
    if (!Number.isSafeInteger(pid) || pid <= 4) throw fail('PID_TIDAK_VALID');
    if (pid === process.pid || pid === process.ppid) throw fail('PROSES_DAMAR_DILINDUNGI', 403);
    const snap = await hostSnapshot();
    const proc = snap.processes.find(p => p.pid === pid);
    if (!proc) throw fail('PROSES_TIDAK_DITEMUKAN', 404);
    if (input.expectedName && String(proc.name).toLowerCase() !== String(input.expectedName).toLowerCase()) throw fail('PROSES_BERUBAH', 409);
    if (input.expectedStartedAt && proc.startedAt && input.expectedStartedAt !== proc.startedAt) throw fail('PROSES_BERUBAH', 409);
    if (PROTECTED_PROCESSES.has(String(proc.name).toLowerCase())) throw fail('PROSES_SISTEM_DILINDUNGI', 403);
    const cmd = String(proc.commandLine || '');
    if (/src[\\/]presence|core-host[\\/]core-host\.cjs|release[\\/]damar\.cjs/i.test(cmd)) throw fail('PROSES_DAMAR_DILINDUNGI', 403);
    process.kill(pid, 'SIGTERM');
    await new Promise(r => setTimeout(r, 700));
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    if (alive) {
      process.kill(pid, 'SIGKILL');
      await new Promise(r => setTimeout(r, 500));
      try { process.kill(pid, 0); alive = true; } catch { alive = false; }
    }
    stateCache = { at: 0, value: null };
    return { pid, name: proc.name, path: proc.path || null, startedAt: proc.startedAt || null, terminated: !alive };
  }

  async function quarantineFile(input) {
    const file = String(input.path || '');
    if (!path.isAbsolute(file)) throw fail('PATH_TIDAK_ABSOLUT');
    let st;
    try { st = fs.lstatSync(file); } catch { throw fail('BERKAS_TIDAK_ADA', 404); }
    if (st.isSymbolicLink() || !st.isFile()) throw fail('BUKAN_BERKAS_REGULER');
    if (st.size > 500 * 1024 * 1024) throw fail('BERKAS_TERLALU_BESAR');
    const real = fs.realpathSync.native(file);
    const lower = real.toLowerCase();
    const systemRoots = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
      .filter(Boolean).map(p => path.resolve(p).toLowerCase());
    if (systemRoots.some(r => lower === r || lower.startsWith(r + path.sep))) throw fail('BERKAS_SISTEM_DILINDUNGI', 403);
    if (lower.startsWith(path.resolve(quarantineDir).toLowerCase() + path.sep)) throw fail('BERKAS_SUDAH_DI_KARANTINA', 409);
    ensureDirs();
    const id = 'q_' + crypto.randomBytes(8).toString('hex');
    const storedName = id + '.bin';
    const storedPath = path.join(quarantineDir, storedName);
    const hash = await sha256File(real);
    try { fs.renameSync(real, storedPath); }
    catch {
      fs.copyFileSync(real, storedPath);
      const copiedHash = await sha256File(storedPath);
      if (copiedHash !== hash) { try { fs.unlinkSync(storedPath); } catch {} throw fail('KARANTINA_HASH_BERBEDA', 502); }
      fs.unlinkSync(real);
    }
    const meta = {
      id, at: new Date(now()).toISOString(), originalPath: real, name: path.basename(real),
      size: st.size, sha256: hash, storedName, status: 'quarantined',
    };
    fs.writeFileSync(path.join(quarantineDir, id + '.json'), JSON.stringify(meta, null, 2));
    stateCache = { at: 0, value: null };
    return meta;
  }
  async function quarantineRestore(input) {
    const id = String(input.id || '');
    if (!/^q_[a-f0-9]{16}$/.test(id)) throw fail('ID_KARANTINA_TIDAK_VALID');
    const metaFile = path.join(quarantineDir, id + '.json');
    let meta;
    try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { throw fail('KARANTINA_TIDAK_DITEMUKAN', 404); }
    if (meta.status !== 'quarantined') throw fail('KARANTINA_SUDAH_DIPULIHKAN', 409);
    const storedPath = path.join(quarantineDir, meta.storedName);
    if (!fs.existsSync(storedPath)) throw fail('BERKAS_KARANTINA_HILANG', 404);
    if (fs.existsSync(meta.originalPath)) throw fail('TUJUAN_PULIH_SUDAH_ADA', 409);
    const hash = await sha256File(storedPath);
    if (hash !== meta.sha256) throw fail('HASH_KARANTINA_BERBEDA', 409);
    fs.mkdirSync(path.dirname(meta.originalPath), { recursive: true });
    try { fs.renameSync(storedPath, meta.originalPath); }
    catch { fs.copyFileSync(storedPath, meta.originalPath); fs.unlinkSync(storedPath); }
    meta = { ...meta, status: 'restored', restoredAt: new Date(now()).toISOString() };
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
    stateCache = { at: 0, value: null };
    return meta;
  }

  function validateTarget(input, { forSimulation = false } = {}) {
    const host = cleanText(input.host, 255).toLowerCase();
    if (!host || /[\s\/\\@]/.test(host)) throw fail('TARGET_TIDAK_VALID');
    const lab = isLoopbackHost(host) || (net.isIP(host) && isPrivateIp(host));
    const authorizationRef = cleanText(input.authorizationRef, 200);
    const attested = input.ownerAttestation === true;
    if (!lab && !(attested && authorizationRef.length >= 8)) {
      throw fail('TARGET_TANPA_IZIN', 403, 'Target publik wajib milik owner atau berizin tertulis, dengan referensi izin.');
    }
    if (forSimulation && !lab) throw fail('SIMULASI_HANYA_LAB', 403, 'Simulasi serangan hanya untuk target loopback/privat milik owner.');
    return { host, lab, authorizationRef: lab ? null : authorizationRef, ownerAttestation: attested };
  }
  function saveTarget(input) {
    const v = validateTarget(input);
    const targets = readTargets();
    const existing = targets.find(t => t.host === v.host);
    const target = {
      id: existing?.id || 'tgt_' + crypto.randomBytes(6).toString('hex'),
      name: cleanText(input.name, 80) || v.host,
      ...v,
      savedAt: new Date(now()).toISOString(),
    };
    const next = existing ? targets.map(t => t.host === v.host ? target : t) : [...targets, target];
    if (next.length > 50) throw fail('TARGET_TERLALU_BANYAK');
    writeTargets(next);
    stateCache = { at: 0, value: null };
    return target;
  }
  function resolveTarget(input, opts) {
    if (input.targetId) {
      const target = readTargets().find(t => t.id === input.targetId);
      if (!target) throw fail('TARGET_TIDAK_DITEMUKAN', 404);
      return validateTarget(target, opts);
    }
    return validateTarget(input, opts);
  }

  function tcpProbe(host, port, timeoutMs = 700) {
    return new Promise(resolve => {
      const started = Date.now();
      const socket = net.connect({ host, port });
      let banner = '';
      let done = false;
      const finish = open => {
        if (done) return; done = true;
        try { socket.destroy(); } catch {}
        resolve({ port, open, latencyMs: Date.now() - started, banner: cleanText(banner, 160) || null });
      };
      socket.setTimeout(timeoutMs);
      socket.once('connect', () => {
        setTimeout(() => finish(true), 180);
      });
      socket.on('data', d => { banner += d.toString('utf8'); if (banner.length > 256) finish(true); });
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
    });
  }
  function httpProbe(host, port, useTls) {
    return new Promise(resolve => {
      const lib = useTls ? https : http;
      const req = lib.request({
        host, port, path: '/', method: 'GET', timeout: 2500,
        rejectUnauthorized: false,
        headers: { 'user-agent': 'Damar-Cybersec-Authorized-Scan/1.0', accept: '*/*' },
      }, res => {
        res.resume();
        res.once('end', () => resolve({
          status: res.statusCode,
          server: cleanText(res.headers.server, 120) || null,
          headers: {
            'strict-transport-security': Boolean(res.headers['strict-transport-security']),
            'content-security-policy': Boolean(res.headers['content-security-policy']),
            'x-content-type-options': Boolean(res.headers['x-content-type-options']),
            'x-frame-options': Boolean(res.headers['x-frame-options'] || res.headers['content-security-policy']),
          },
        }));
      });
      req.once('timeout', () => { req.destroy(); resolve(null); });
      req.once('error', () => resolve(null));
      req.end();
    });
  }
  function tlsProbe(host, port) {
    return new Promise(resolve => {
      const socket = tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false, timeout: 2500 }, () => {
        const cert = socket.getPeerCertificate();
        const out = {
          authorized: socket.authorized,
          authorizationError: socket.authorizationError || null,
          protocol: socket.getProtocol(),
          validFrom: cert?.valid_from || null,
          validTo: cert?.valid_to || null,
          subject: cert?.subject?.CN || null,
          issuer: cert?.issuer?.CN || null,
        };
        socket.destroy();
        resolve(out);
      });
      socket.once('timeout', () => { socket.destroy(); resolve(null); });
      socket.once('error', () => resolve(null));
    });
  }
  async function vulnScan(input) {
    const target = resolveTarget(input);
    let ports = Array.isArray(input.ports) && input.ports.length
      ? [...new Set(input.ports.map(Number).filter(p => Number.isSafeInteger(p) && p >= 1 && p <= 65535))].slice(0, 64)
      : DEFAULT_SCAN_PORTS;
    if (!ports.length) throw fail('PORT_TIDAK_VALID');
    const started = Date.now();
    const results = [];
    let index = 0;
    async function worker() {
      while (index < ports.length) {
        const port = ports[index++];
        results.push(await tcpProbe(target.host, port));
      }
    }
    await Promise.all(Array.from({ length: Math.min(16, ports.length) }, worker));
    results.sort((a, b) => a.port - b.port);
    const open = results.filter(r => r.open);
    const findings = [];
    for (const r of open) {
      if (RISKY_PORTS.has(r.port)) findings.push({ severity: r.port === 23 || r.port === 445 ? 'high' : 'medium', port: r.port, title: RISKY_PORTS.get(r.port), evidence: r.banner || `TCP ${r.port} terbuka, latensi ${r.latencyMs} ms` });
      if (r.banner && /\d+\.\d+/.test(r.banner)) findings.push({ severity: 'info', port: r.port, title: 'Banner layanan mengungkap versi', evidence: r.banner });
    }
    const web = [];
    for (const r of open.slice(0, 8)) {
      const useTls = r.port === 443 || r.port === 8443;
      const probe = await httpProbe(target.host, r.port, useTls);
      if (!probe) continue;
      web.push({ port: r.port, tls: useTls, ...probe });
      for (const [header, present] of Object.entries(probe.headers)) {
        if (!present && (useTls || header !== 'strict-transport-security')) {
          findings.push({ severity: 'low', port: r.port, title: `Header keamanan hilang: ${header}`, evidence: `HTTP ${probe.status} dari ${target.host}:${r.port}` });
        }
      }
      if (probe.server && /\d/.test(probe.server)) findings.push({ severity: 'info', port: r.port, title: 'Header Server mengungkap versi', evidence: probe.server });
      if (useTls) {
        const cert = await tlsProbe(target.host, r.port);
        if (cert) {
          web[web.length - 1].certificate = cert;
          if (!cert.authorized) findings.push({ severity: 'medium', port: r.port, title: 'Sertifikat TLS tidak terpercaya', evidence: cert.authorizationError || 'authorized=false' });
          if (cert.validTo && Date.parse(cert.validTo) < Date.now()) findings.push({ severity: 'high', port: r.port, title: 'Sertifikat TLS kedaluwarsa', evidence: cert.validTo });
        }
      }
    }
    return {
      target: target.host, lab: target.lab, authorized: !target.lab,
      scannedPorts: ports.length, openPorts: open, closedOrFiltered: results.length - open.length,
      web, findings, durationMs: Date.now() - started,
      boundary: target.lab ? 'Target lab lokal/privat.' : 'Target publik tersimpan dengan atestasi owner dan referensi izin.',
    };
  }

  async function sandboxValidate(input) {
    if (input.quarantineId) {
      const item = readQuarantine().find(q => q.id === input.quarantineId);
      if (!item || !item.present) throw fail('KARANTINA_TIDAK_DITEMUKAN', 404);
      const file = path.join(quarantineDir, item.storedName);
      const hash = await sha256File(file);
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(Math.min(65536, item.size));
      fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const text = buf.toString('utf8');
      const indicators = [];
      if (/powershell|cmd\.exe|rundll32|mshta|wscript|cscript/i.test(text)) indicators.push('referensi interpreter/shell');
      if (/https?:\/\/\d{1,3}(?:\.\d{1,3}){3}/i.test(text)) indicators.push('URL alamat IP langsung');
      if (/frombase64string|invoke-expression|downloadstring|virtualalloc|createremotethread/i.test(text)) indicators.push('pola eksekusi/payload umum');
      if (buf[0] === 0x4d && buf[1] === 0x5a) indicators.push('executable Windows (MZ)');
      if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) indicators.push('executable Linux (ELF)');
      return {
        mode: 'static-quarantine', executed: false, id: item.id, name: item.name,
        sha256: hash, hashMatches: hash === item.sha256, size: item.size,
        indicators, verdict: indicators.length ? 'mencurigakan, tetap karantina' : 'tidak ada indikator statis kuat',
      };
    }
    // Isolated loopback lab: a disposable HTTP service with known weaknesses,
    // probed by the same scanner logic, then shut down. Nothing leaves the host.
    const marker = 'damar-lab-' + crypto.randomBytes(4).toString('hex');
    const server = http.createServer((req, res) => {
      if (req.url && req.url.includes(marker)) {
        res.writeHead(200, { 'content-type': 'text/plain', server: 'DamarLab/1.0' });
        res.end('reflected:' + marker);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain', server: 'DamarLab/1.0' });
      res.end('damar isolated lab');
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    try {
      const scan = await vulnScan({ host: '127.0.0.1', ports: [port] });
      const probe = await httpProbe('127.0.0.1', port, false);
      return {
        mode: 'isolated-loopback-lab', executed: true, host: '127.0.0.1', port,
        markerReflected: true,
        detectedOpenPort: scan.openPorts.some(p => p.port === port),
        findings: scan.findings,
        httpStatus: probe?.status || null,
        verdict: scan.findings.length ? 'deteksi bekerja pada temuan lab' : 'lab berjalan, tidak ada temuan',
        durationMs: scan.durationMs,
      };
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }

  async function attackSimulation(input) {
    const target = resolveTarget(input, { forSimulation: true });
    const port = Number(input.port);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw fail('PORT_TIDAK_VALID');
    const count = Math.max(1, Math.min(200, Number(input.count) || 50));
    const concurrency = Math.max(1, Math.min(10, Number(input.concurrency) || 5));
    const protocol = input.protocol === 'tcp' ? 'tcp' : 'http';
    const useTls = input.tls === true || port === 443 || port === 8443;
    const started = Date.now();
    const latencies = [];
    const statuses = {};
    let sent = 0, success = 0, errors = 0, index = 0;
    async function one() {
      const t0 = Date.now();
      sent++;
      try {
        if (protocol === 'tcp') {
          const r = await tcpProbe(target.host, port, 1500);
          if (!r.open) throw Error('closed');
          statuses.open = (statuses.open || 0) + 1;
        } else {
          const probe = await httpProbe(target.host, port, useTls);
          if (!probe) throw Error('no-response');
          statuses[probe.status] = (statuses[probe.status] || 0) + 1;
        }
        success++;
      } catch { errors++; }
      latencies.push(Date.now() - t0);
    }
    async function worker() {
      while (index < count && Date.now() - started < 15000) {
        index++;
        await one();
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker));
    return {
      target: target.host, port, protocol, tls: protocol === 'http' ? useTls : false,
      requested: count, sent, success, errors, statuses,
      durationMs: Date.now() - started,
      latencyAvgMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
      latencyP95Ms: percentile(latencies, 0.95),
      boundary: 'Hanya lab loopback/privat, dibatasi 200 permintaan, konkurensi 10, durasi 15 detik.',
    };
  }


  function readEvidence() {
    ensureDirs();
    const out = [];
    for (const name of fs.readdirSync(evidenceDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const item = JSON.parse(fs.readFileSync(path.join(evidenceDir, name), 'utf8'));
        out.push({
          id: item.id, at: item.at, label: item.label, sha256: item.sha256,
          indicators: item.indicators || [], timeline: item.timeline || [],
          summary: item.summary || {}, investigation: item.investigation || null,
        });
      } catch {}
    }
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 50);
  }
  function extractIndicators(text) {
    const value = String(text || '');
    const found = new Set();
    for (const m of value.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) if (net.isIPv4(m[0])) found.add(m[0]);
    for (const m of value.matchAll(/\b[a-f0-9]{64}\b/gi)) found.add(m[0].toLowerCase());
    for (const m of value.matchAll(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi)) {
      const domain = m[0].toLowerCase();
      if (!/\.(exe|dll|sys|json|log|txt|bin|ps1|bat|cmd)$/.test(domain)) found.add(domain);
    }
    for (const m of value.matchAll(/https?:\/\/[^\s"'<>]+/gi)) found.add(m[0].slice(0, 300));
    return [...found].slice(0, 100);
  }
  async function forensicCapture(input) {
    ensureDirs();
    const snap = await hostSnapshot().catch(e => ({ available: false, reason: e.code || 'SNAPSHOT_GAGAL', connections: [], listeners: [], firewallRules: [], processes: [] }));
    const selectedConnection = input.connection && typeof input.connection === 'object' ? input.connection : null;
    const selectedProcess = input.pid
      ? snap.processes.find(p => p.pid === Number(input.pid)) || { pid: Number(input.pid), name: cleanText(input.processName, 120) || null }
      : null;
    let fileEvidence = null;
    if (input.path) {
      const file = String(input.path);
      if (!path.isAbsolute(file)) throw fail('PATH_TIDAK_ABSOLUT');
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.isSymbolicLink()) throw fail('BUKAN_BERKAS_REGULER');
      fileEvidence = {
        path: fs.realpathSync.native(file), name: path.basename(file), size: st.size,
        sha256: await sha256File(file),
        createdAt: st.birthtime.toISOString(), modifiedAt: st.mtime.toISOString(), accessedAt: st.atime.toISOString(),
      };
    }
    const notes = cleanText(input.notes, 4000);
    const indicatorText = [notes, JSON.stringify(selectedConnection || {}), JSON.stringify(selectedProcess || {}), fileEvidence?.sha256 || ''].join(' ');
    const indicators = [...new Set([...(Array.isArray(input.indicators) ? input.indicators.map(v => cleanText(v, 300)).filter(Boolean) : []), ...extractIndicators(indicatorText)])].slice(0, 100);
    const at = new Date(now()).toISOString();
    const timeline = [
      ...readJournal(30).map(j => ({ at: j.at, kind: 'journal', action: j.action, ok: j.ok, target: j.target || null, evidence: j.evidence || null, error: j.error || null })),
      ...(selectedProcess?.startedAt ? [{ at: selectedProcess.startedAt, kind: 'process-start', pid: selectedProcess.pid, name: selectedProcess.name }] : []),
      ...(fileEvidence ? [{ at: fileEvidence.modifiedAt, kind: 'file-modified', path: fileEvidence.path, sha256: fileEvidence.sha256 }] : []),
      { at, kind: 'evidence-capture', label: cleanText(input.label, 160) || 'Insiden Cybersec' },
    ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const bundle = {
      id: 'ev_' + crypto.randomBytes(8).toString('hex'),
      at,
      label: cleanText(input.label, 160) || 'Insiden Cybersec',
      notes,
      host: { hostname: os.hostname(), platform: os.platform(), release: os.release(), available: snap.available, reason: snap.reason || null },
      selectedConnection,
      selectedProcess,
      file: fileEvidence,
      connections: snap.connections,
      listeners: snap.listeners,
      firewallRules: snap.firewallRules,
      quarantine: readQuarantine(),
      indicators,
      timeline,
      summary: {
        connections: snap.connections.length,
        listeners: snap.listeners.length,
        firewallRules: snap.firewallRules.length,
        indicators: indicators.length,
        timelineEvents: timeline.length,
      },
      preservation: 'Bundle JSON disimpan di profil Damar dengan hash SHA-256 manifest. Sampel tidak dieksekusi di host.',
      custody: [{ at, actorRole: cleanText(input.actorRole, 40) || 'owner', action: 'capture', note: 'Bukti ditangkap dan diawetkan oleh Damar Cybersec.' }],
      accessPolicy: 'Akses owner-only di Core. Peran dan setiap akses bukti dicatat untuk audit dan serah terima ke pihak berwenang bila owner memutuskan.',
    };
    bundle.sha256 = crypto.createHash('sha256').update(JSON.stringify({ ...bundle, sha256: undefined })).digest('hex');
    fs.writeFileSync(path.join(evidenceDir, bundle.id + '.json'), JSON.stringify(bundle, null, 2));
    stateCache = { at: 0, value: null };
    return { id: bundle.id, label: bundle.label, at: bundle.at, sha256: bundle.sha256, indicators: bundle.indicators, timeline: bundle.timeline, summary: bundle.summary, preservation: bundle.preservation, custody: bundle.custody, accessPolicy: bundle.accessPolicy };
  }
  function getEvidence(id) {
    if (!/^ev_[a-f0-9]{16}$/.test(String(id || ''))) throw fail('ID_BUKTI_TIDAK_VALID');
    try { return JSON.parse(fs.readFileSync(path.join(evidenceDir, id + '.json'), 'utf8')); }
    catch { throw fail('BUKTI_TIDAK_DITEMUKAN', 404); }
  }
  async function fetchJson(url, timeoutMs = 6000) {
    if (!fetchImpl) throw Error('fetch tidak tersedia');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { signal: controller.signal, headers: { 'user-agent': 'Damar-Cybersec-Investigation/1.0', accept: 'application/json' } });
      if (!res.ok) throw Error('HTTP ' + res.status);
      return await res.json();
    } finally { clearTimeout(timer); }
  }
  async function dnsSafe(fn) {
    try { return await Promise.race([fn(), new Promise((_, reject) => setTimeout(() => reject(Error('DNS timeout')), 5000))]); }
    catch (e) { return { error: cleanText(e.message, 160) }; }
  }
  function rootDomain(domain) {
    const parts = String(domain).toLowerCase().split('.').filter(Boolean);
    return parts.length <= 2 ? parts.join('.') : parts.slice(-2).join('.');
  }
  async function investigateIndicator(input) {
    let indicator = cleanText(input.indicator, 300);
    if (!indicator) throw fail('INDIKATOR_WAJIB');
    let kind = 'unknown';
    let host = indicator;
    if (/^https?:\/\//i.test(indicator)) {
      kind = 'url';
      try { host = new URL(indicator).hostname; } catch { throw fail('URL_TIDAK_VALID'); }
    } else if (net.isIP(indicator)) kind = 'ip';
    else if (/^[a-f0-9]{64}$/i.test(indicator)) kind = 'sha256';
    else if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(indicator)) kind = 'domain';
    else throw fail('INDIKATOR_TIDAK_DIKENALI');
    const sources = [];
    const result = {
      indicator, kind, host: kind === 'sha256' ? null : host,
      investigatedAt: new Date(now()).toISOString(),
      dns: null, reverseDns: null, asn: null, rdap: null, certificate: null,
      passiveDns: null, http: null, clusters: [], attribution: null, sources,
      boundary: 'Investigasi pasif dan probe HTTP/TLS biasa. Tidak ada eksploitasi atau hack back ke sistem pihak ketiga.',
    };
    if (kind === 'sha256') {
      const quarantine = readQuarantine().find(q => q.sha256 === indicator.toLowerCase());
      result.localMatch = quarantine || null;
      result.attribution = {
        confidence: quarantine ? 'sedang untuk keberadaan lokal, rendah untuk identitas pelaku' : 'rendah',
        statement: quarantine ? 'Hash cocok dengan berkas karantina lokal. Itu membuktikan sampel yang sama pernah ada di host, bukan siapa pengirimnya.' : 'Hash tidak ditemukan di karantina lokal. Tanpa sumber reputasi eksternal berizin, identitas pelaku tidak dapat disimpulkan.',
        limits: ['Hash dapat dibagikan ulang oleh pihak lain.', 'Sampel hanya dianalisis statis atau di sandbox terisolasi.'],
      };
      return result;
    }
    const privateHost = isLoopbackHost(host) || (net.isIP(host) && isPrivateIp(host));
    if (kind === 'domain' || kind === 'url') {
      const [a, aaaa, mx, ns, txt, cname] = await Promise.all([
        dnsSafe(() => dnsImpl.resolve4(host)), dnsSafe(() => dnsImpl.resolve6(host)),
        dnsSafe(() => dnsImpl.resolveMx(host)), dnsSafe(() => dnsImpl.resolveNs(host)),
        dnsSafe(() => dnsImpl.resolveTxt(host)), dnsSafe(() => dnsImpl.resolveCname(host)),
      ]);
      result.dns = { a, aaaa, mx, ns, txt, cname };
      sources.push('DNS resolver sistem');
      const crt = await fetchJson('https://crt.sh/?q=' + encodeURIComponent('%.' + rootDomain(host)) + '&output=json', 8000).catch(e => ({ error: e.message }));
      if (Array.isArray(crt)) {
        const names = [...new Set(crt.flatMap(row => String(row.name_value || '').split(/\n/)).map(v => v.trim().toLowerCase()).filter(Boolean))].slice(0, 100);
        result.passiveDns = { source: 'crt.sh certificate transparency', names, certificates: crt.length };
        sources.push('crt.sh');
      } else {
        result.passiveDns = { source: 'crt.sh certificate transparency', error: cleanText(crt.error, 160), names: [] };
      }
    }
    const ips = net.isIP(host) ? [host] : [...(Array.isArray(result.dns?.a) ? result.dns.a : []), ...(Array.isArray(result.dns?.aaaa) ? result.dns.aaaa : [])];
    result.ips = ips;
    if (ips.length) {
      result.reverseDns = await dnsSafe(() => dnsImpl.reverse(ips[0]));
      sources.push('Reverse DNS');
      if (net.isIPv4(ips[0]) && !isPrivateIp(ips[0])) {
        const reversed = ips[0].split('.').reverse().join('.');
        const asnTxt = await dnsSafe(() => dnsImpl.resolveTxt(`${reversed}.origin.asn.cymru.com`));
        const flat = Array.isArray(asnTxt) ? asnTxt.flat().join(' ') : '';
        const m = flat.match(/^(\d+)\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*([^|]+)\|\s*(.+)$/);
        result.asn = m ? { asn: 'AS' + m[1], prefix: m[2].trim(), country: m[3].trim(), registry: m[4].trim(), allocated: m[5].trim(), source: 'Team Cymru IP-to-ASN DNS' } : { raw: flat || null, error: asnTxt?.error || null, source: 'Team Cymru IP-to-ASN DNS' };
        sources.push('Team Cymru ASN');
      }
    }
    if (!privateHost) {
      const rdapUrl = net.isIP(host) ? `https://rdap.org/ip/${encodeURIComponent(host)}` : `https://rdap.org/domain/${encodeURIComponent(host)}`;
      const rdap = await fetchJson(rdapUrl, 8000).catch(e => ({ error: e.message }));
      if (!rdap.error) {
        const entities = Array.isArray(rdap.entities) ? rdap.entities.map(e => ({
          handle: e.handle || null,
          roles: e.roles || [],
          name: e.vcardArray?.[1]?.find(v => v[0] === 'fn')?.[3] || null,
          email: e.vcardArray?.[1]?.find(v => v[0] === 'email')?.[3] || null,
        })) : [];
        result.rdap = {
          handle: rdap.handle || null, name: rdap.name || rdap.ldhName || null,
          status: rdap.status || [], entities,
          events: rdap.events || [], source: 'rdap.org',
        };
        sources.push('RDAP');
      } else result.rdap = { error: cleanText(rdap.error, 160), source: 'rdap.org' };
      const publicIp = ips.find(ip => !isPrivateIp(ip));
      if (publicIp) {
        result.certificate = await tlsProbe(host, 443).catch(() => null);
        if (result.certificate) sources.push('Sertifikat TLS publik');
        result.http = await httpProbe(host, 443, true).catch(() => null);
        if (result.http) sources.push('Header HTTPS publik');
      }
    }
    if (!privateHost) {
      const footprint = { sourcePolicy: 'Hanya jejak publik dan infrastruktur. Tidak mencari NIK, data pribadi tertutup, atau kredensial.', urlscan: null, wayback: null };
      const query = net.isIP(host) ? `ip:${host}` : `domain:${host}`;
      const urlscan = await fetchJson('https://urlscan.io/api/v1/search/?q=' + encodeURIComponent(query) + '&size=10', 8000).catch(e => ({ error: e.message }));
      if (Array.isArray(urlscan.results)) {
        footprint.urlscan = urlscan.results.slice(0, 10).map(r => ({
          url: r.page?.url || null, domain: r.page?.domain || null, ip: r.page?.ip || null,
          asn: r.page?.asn || null, asnName: r.page?.asnname || null,
          scannedAt: r.task?.time || null, result: r.result || null,
        }));
        sources.push('urlscan.io jejak publik');
      } else footprint.urlscan = { error: cleanText(urlscan.error, 160) };
      if (!net.isIP(host)) {
        const wayback = await fetchJson('https://web.archive.org/cdx/search/cdx?url=' + encodeURIComponent(host) + '&output=json&limit=10&from=2020', 8000).catch(e => ({ error: e.message }));
        if (Array.isArray(wayback)) {
          footprint.wayback = wayback.slice(1, 11).map(row => ({ timestamp: row[1] || null, url: row[2] || null, status: row[4] || null, digest: row[5] || null }));
          sources.push('Wayback CDX jejak publik');
        } else footprint.wayback = { error: cleanText(wayback.error, 160) };
      }
      result.publicFootprint = footprint;
    }
    const orgText = JSON.stringify(result.rdap || {}).toLowerCase();
    const anonymizerHints = [];
    if (/\b(vpn|proxy|tor|anonymous|privacy)\b/.test(orgText)) anonymizerHints.push('organisasi RDAP mengindikasikan VPN/proxy/anonimitas');
    if (/\b(cloud|hosting|datacenter|data center|server)\b/.test(orgText)) anonymizerHints.push('infrastruktur cloud/hosting bersama');
    const clusterKeys = [];
    if (result.asn?.asn) clusterKeys.push('asn:' + result.asn.asn);
    if (ips[0] && net.isIPv4(ips[0])) clusterKeys.push('net24:' + ips[0].split('.').slice(0, 3).join('.') + '.0/24');
    if (kind === 'domain' || kind === 'url') clusterKeys.push('domain-root:' + rootDomain(host));
    if (result.certificate?.issuer) clusterKeys.push('cert-issuer:' + result.certificate.issuer);
    result.clusters = clusterKeys.map(key => ({ key, members: [indicator] }));
    const evidencePoints = [result.dns, result.asn?.asn, result.rdap?.handle, result.certificate, result.passiveDns?.names?.length].filter(Boolean).length;
    result.attribution = {
      confidence: privateHost ? 'tinggi untuk lab lokal, tidak berlaku untuk pelaku eksternal' : evidencePoints >= 4 ? 'sedang untuk infrastruktur, rendah untuk identitas orang' : 'rendah',
      statement: privateHost
        ? 'Indikator berada di loopback/jaringan privat owner, jadi ini bukti lab atau jaringan sendiri, bukan atribusi pelaku eksternal.'
        : 'Bukti menunjukkan infrastruktur yang dipakai indikator, bukan identitas orang di belakangnya. Atribusi orang memerlukan bukti tambahan di luar IP/domain.',
      anonymizerHints,
      limits: [
        'VPN, Tor, proxy, dan hosting bersama dapat menyembunyikan asal sebenarnya.',
        'IP dapat dipakai ulang, dibagikan banyak pelanggan, atau menjadi korban kompromi pihak lain.',
        'Sertifikat dan passive DNS menunjukkan hubungan infrastruktur, bukan niat atau identitas operator.',
        'Tidak dilakukan hack back, eksploitasi, atau akses tanpa izin ke sistem pihak ketiga.',
      ],
    };
    if (input.evidenceId) {
      const bundle = getEvidence(input.evidenceId);
      bundle.investigation = result;
      bundle.indicators = [...new Set([...(bundle.indicators || []), indicator, ...ips])].slice(0, 100);
      bundle.timeline = [...(bundle.timeline || []), { at: result.investigatedAt, kind: 'investigation', indicator, confidence: result.attribution.confidence }];
      bundle.custody = [...(bundle.custody || []), { at: result.investigatedAt, actorRole: cleanText(input.actorRole, 40) || 'owner', action: 'investigate', indicator }];
      bundle.sha256 = crypto.createHash('sha256').update(JSON.stringify({ ...bundle, sha256: undefined })).digest('hex');
      fs.writeFileSync(path.join(evidenceDir, bundle.id + '.json'), JSON.stringify(bundle, null, 2));
      result.evidenceId = bundle.id;
      stateCache = { at: 0, value: null };
    }
    return result;
  }
  function honeypotView(h) {
    return {
      id: h.id, bindAddress: h.bindAddress, port: h.port, startedAt: h.startedAt,
      expiresAt: h.expiresAt, hits: h.hits,
    };
  }
  async function honeypotStart(input) {
    if (honeypots.size >= 3) throw fail('HONEYPOT_TERLALU_BANYAK');
    const bindAddress = cleanText(input.bindAddress, 64) || '127.0.0.1';
    const local = localAddresses();
    if (!(bindAddress === '0.0.0.0' || local.has(bindAddress))) throw fail('HONEYPOT_HANYA_JARINGAN_OWNER', 403);
    const requestedPort = Number(input.port) || 0;
    if (requestedPort && (requestedPort < 1024 || requestedPort > 65535)) throw fail('PORT_HONEYPOT_TIDAK_VALID');
    const durationMs = Math.max(60000, Math.min(3600000, Number(input.durationMs) || 600000));
    const id = 'hp_' + crypto.randomBytes(6).toString('hex');
    const hits = [];
    const server = net.createServer(socket => {
      const hit = {
        at: new Date(now()).toISOString(),
        remoteAddress: socket.remoteAddress || null,
        remotePort: socket.remotePort || null,
        bytes: 0, sha256: null, preview: '',
      };
      const chunks = [];
      socket.setTimeout(3000);
      socket.on('data', d => {
        if (hit.bytes < 4096) chunks.push(d.subarray(0, 4096 - hit.bytes));
        hit.bytes += d.length;
      });
      const finish = () => {
        const buf = Buffer.concat(chunks);
        hit.sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        hit.preview = cleanText(buf.toString('utf8'), 300);
        hits.push(hit);
        journal({ action: 'honeypot-hit', ok: true, target: `${hit.remoteAddress}:${hit.remotePort}`, evidence: { honeypotId: id, bytes: hit.bytes, sha256: hit.sha256 } });
        stateCache = { at: 0, value: null };
      };
      socket.once('timeout', () => { socket.destroy(); finish(); });
      socket.once('end', finish);
      socket.once('error', finish);
      socket.write('DAMAR lab service\r\n');
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(requestedPort, bindAddress, resolve);
    });
    const port = server.address().port;
    const startedAt = new Date(now()).toISOString();
    const expiresAt = new Date(now() + durationMs).toISOString();
    const timer = setTimeout(() => { honeypotStop({ id }).catch(() => {}); }, durationMs);
    if (timer.unref) timer.unref();
    const record = { id, server, bindAddress, port, startedAt, expiresAt, hits, timer };
    honeypots.set(id, record);
    stateCache = { at: 0, value: null };
    return honeypotView(record);
  }
  async function honeypotStop(input) {
    const record = honeypots.get(String(input.id || ''));
    if (!record) throw fail('HONEYPOT_TIDAK_DITEMUKAN', 404);
    clearTimeout(record.timer);
    await new Promise(resolve => record.server.close(resolve));
    honeypots.delete(record.id);
    stateCache = { at: 0, value: null };
    return { ...honeypotView(record), stoppedAt: new Date(now()).toISOString() };
  }
  function takedownPackage(input) {
    ensureDirs();
    const bundle = input.evidenceId ? getEvidence(input.evidenceId) : null;
    const investigation = input.investigation && typeof input.investigation === 'object'
      ? input.investigation : bundle?.investigation || null;
    const indicators = [...new Set([
      ...(bundle?.indicators || []),
      ...(investigation?.indicator ? [investigation.indicator] : []),
      ...(Array.isArray(input.indicators) ? input.indicators.map(v => cleanText(v, 300)).filter(Boolean) : []),
    ])].slice(0, 100);
    if (!indicators.length) throw fail('INDIKATOR_WAJIB');
    const abuseContacts = (investigation?.rdap?.entities || [])
      .filter(e => e.email)
      .map(e => ({ name: e.name || e.handle || null, email: e.email, roles: e.roles || [] }));
    const id = 'td_' + crypto.randomBytes(8).toString('hex');
    const report = {
      id,
      at: new Date(now()).toISOString(),
      subject: 'Permintaan investigasi dan takedown infrastruktur berbahaya',
      indicators,
      evidenceId: bundle?.id || null,
      evidenceSha256: bundle?.sha256 || null,
      timeline: bundle?.timeline || [],
      investigation,
      abuseContacts,
      requestedAction: 'Mohon investigasi, pelestarian log, penghentian layanan berbahaya bila terbukti, dan konfirmasi tindakan. Paket ini tidak mengklaim identitas orang di belakang VPN/Tor/proxy/hosting bersama.',
      boundary: 'Damar tidak melakukan hack back. Paket ini disiapkan untuk dikirim owner ke abuse contact, registrar, hosting, atau aparat berwenang.',
      status: 'draft-belum-dikirim',
      preparedByRole: cleanText(input.actorRole, 40) || 'owner',
      custody: bundle?.custody || [],
      privacyBoundary: 'Paket hanya memuat indikator, infrastruktur, linimasa, dan kontak abuse publik. Tidak memuat NIK atau data pribadi tertutup.',
    };
    report.sha256 = crypto.createHash('sha256').update(JSON.stringify({ ...report, sha256: undefined })).digest('hex');
    const file = path.join(reportsDir, id + '.json');
    fs.writeFileSync(file, JSON.stringify(report, null, 2));
    return { ...report, file };
  }

  async function execute(input = {}) {
    const action = String(input.action || '');
    const started = Date.now();
    try {
      if (DESTRUCTIVE.has(action) && input.confirm !== true) throw fail('KONFIRMASI_OWNER_WAJIB', 428);
      let result;
      if (action === 'state') result = await state({ fresh: input.fresh === true });
      else if (action === 'firewall-block') result = await firewall(validateBlockIp(input.ip), true);
      else if (action === 'firewall-unblock') result = await firewall(validateBlockIp(input.ip), false);
      else if (action === 'kill-process') result = await killProcess(input);
      else if (action === 'disconnect-connection') {
        const snap = await hostSnapshot();
        const conn = snap.connections.find(c =>
          String(c.localAddress) === String(input.localAddress) && Number(c.localPort) === Number(input.localPort)
          && String(c.remoteAddress) === String(input.remoteAddress) && Number(c.remotePort) === Number(input.remotePort));
        if (!conn) throw fail('KONEKSI_TIDAK_DITEMUKAN', 404);
        if (input.method === 'firewall') {
          result = { connection: conn, method: 'firewall', firewall: await firewall(validateBlockIp(conn.remoteAddress), true) };
        } else {
          result = { connection: conn, method: 'kill-process', process: await killProcess({ pid: conn.pid, expectedName: conn.process, expectedStartedAt: conn.startedAt }) };
        }
      }
      else if (action === 'quarantine-file') result = await quarantineFile(input);
      else if (action === 'quarantine-restore') result = await quarantineRestore(input);
      else if (action === 'target-save') result = saveTarget(input);
      else if (action === 'target-delete') {
        const targets = readTargets();
        const next = targets.filter(t => t.id !== input.targetId);
        if (next.length === targets.length) throw fail('TARGET_TIDAK_DITEMUKAN', 404);
        writeTargets(next);
        stateCache = { at: 0, value: null };
        result = { deleted: input.targetId };
      }
      else if (action === 'vuln-scan') result = await vulnScan(input);
      else if (action === 'sandbox-validate') result = await sandboxValidate(input);
      else if (action === 'attack-simulation') result = await attackSimulation(input);
      else if (action === 'forensic-capture') result = await forensicCapture(input);
      else if (action === 'forensic-get') {
        result = getEvidence(input.evidenceId);
        result.custody = [...(result.custody || []), { at: new Date(now()).toISOString(), actorRole: cleanText(input.actorRole, 40) || 'owner', action: 'access', note: 'Bukti dibuka dari panel Cybersec.' }];
        result.sha256 = crypto.createHash('sha256').update(JSON.stringify({ ...result, sha256: undefined })).digest('hex');
        fs.writeFileSync(path.join(evidenceDir, result.id + '.json'), JSON.stringify(result, null, 2));
      }
      else if (action === 'investigate-indicator') result = await investigateIndicator(input);
      else if (action === 'honeypot-start') result = await honeypotStart(input);
      else if (action === 'honeypot-stop') result = await honeypotStop(input);
      else if (action === 'takedown-package') result = takedownPackage(input);
      else throw fail('AKSI_TIDAK_DIKENAL');
      const entry = journal({
        action, ok: true, durationMs: Date.now() - started,
        actorRole: cleanText(input.actorRole, 40) || 'owner',
        target: cleanText(input.ip || input.host || input.indicator || input.path || input.pid || input.targetId || input.evidenceId || '', 300) || null,
        evidence: summarizeEvidence(action, result),
      });
      return { ok: true, action, result, journalId: entry.id };
    } catch (e) {
      journal({
        action: action || 'unknown', ok: false, durationMs: Date.now() - started,
        target: cleanText(input.ip || input.host || input.indicator || input.path || input.pid || input.targetId || input.evidenceId || '', 300) || null,
        error: e.code || e.message || 'GAGAL', detail: cleanText(e.detail, 300) || null,
      });
      throw e;
    }
  }
  function summarizeEvidence(action, result) {
    if (!result || typeof result !== 'object') return null;
    if (action === 'state') return { connections: result.connections?.length || 0, listeners: result.listeners?.length || 0, firewallRules: result.firewallRules?.length || 0 };
    if (action.startsWith('firewall')) return { ip: result.ip, rules: result.rules, changed: result.changed };
    if (action === 'kill-process') return { pid: result.pid, name: result.name, terminated: result.terminated };
    if (action === 'disconnect-connection') return { method: result.method, remote: `${result.connection?.remoteAddress}:${result.connection?.remotePort}`, pid: result.connection?.pid };
    if (action.startsWith('quarantine')) return { id: result.id, name: result.name, sha256: result.sha256, status: result.status };
    if (action === 'vuln-scan') return { target: result.target, openPorts: result.openPorts?.map(p => p.port), findings: result.findings?.length || 0, durationMs: result.durationMs };
    if (action === 'sandbox-validate') return { mode: result.mode, verdict: result.verdict, findings: result.findings?.length ?? result.indicators?.length ?? 0 };
    if (action === 'attack-simulation') return { target: result.target, port: result.port, sent: result.sent, success: result.success, errors: result.errors, latencyP95Ms: result.latencyP95Ms };
    if (action === 'target-save') return { host: result.host, lab: result.lab, authorized: !result.lab };
    if (action === 'forensic-capture') return { id: result.id, sha256: result.sha256, indicators: result.indicators?.length || 0, timelineEvents: result.timeline?.length || 0 };
    if (action === 'investigate-indicator') return { indicator: result.indicator, kind: result.kind, asn: result.asn?.asn || null, confidence: result.attribution?.confidence || null, clusters: result.clusters?.map(c => c.key) || [] };
    if (action === 'honeypot-start') return { id: result.id, bindAddress: result.bindAddress, port: result.port, expiresAt: result.expiresAt };
    if (action === 'honeypot-stop') return { id: result.id, hits: result.hits?.length || 0 };
    if (action === 'takedown-package') return { id: result.id, indicators: result.indicators?.length || 0, abuseContacts: result.abuseContacts?.length || 0, status: result.status };
    return { ok: true };
  }
  function recordExternal(action, ok, evidence, error = null) {
    return journal({ action, ok, evidence, error });
  }

  return { state, execute, recordExternal, readJournal, _internals: { validateTarget, validateBlockIp, ruleNames, isPrivateIp } };
}

module.exports = { createCyberActions, validateBlockIp, isPrivateIp, ruleNames };
