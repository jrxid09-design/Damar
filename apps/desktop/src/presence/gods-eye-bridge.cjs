'use strict';
// Damar-side integration bridge for bilawalsidhu/gods-eye-view (OE-7).
// Never modifies the external God's Eye repository: probes loopback ports or
// launches the external app as an isolated child process and bridges Damar
// Core watchpoints/alerts to Presence and Notch.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CANDIDATE_URLS = [
  process.env.DAMAR_GODS_EYE_URL,
  'http://127.0.0.1:5173',
  'http://127.0.0.1:4173',
].filter(u => typeof u === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(u));

function findRepoDir() {
  const candidates = [
    process.env.DAMAR_GODS_EYE_DIR,
    'D:\\Damar\\gods-eye-view',
    path.join(os.homedir(), 'workspace', 'gods-eye-study'),
    'C:\\Workspace\\gods-eye-view',
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'vite.config.js'))) {
        return dir;
      }
    } catch {}
  }
  return null;
}

function probeUrl(url, timeoutMs = 1000) {
  return new Promise(resolve => {
    try {
      const req = http.get(url, { timeout: timeoutMs }, res => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 500);
      });
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.on('error', () => resolve(false));
    } catch { resolve(false); }
  });
}

function createGodsEyeBridge() {
  let child = null;
  let childUrl = null;

  async function detectRunning() {
    if (childUrl && await probeUrl(childUrl, 800)) return childUrl;
    for (const u of CANDIDATE_URLS) {
      if (await probeUrl(u, 800)) return u;
    }
    return null;
  }

  async function status() {
    const repoDir = findRepoDir();
    const repoFound = Boolean(repoDir);
    const depsInstalled = repoFound && fs.existsSync(path.join(repoDir, 'node_modules', 'vite'));
    const builtDist = repoFound && fs.existsSync(path.join(repoDir, 'dist', 'index.html'));
    const runningUrl = await detectRunning();
    return {
      repoFound,
      repoDir,
      depsInstalled,
      builtDist,
      running: Boolean(runningUrl),
      url: runningUrl,
      reason: runningUrl ? null : !repoFound ? 'REPO_NOT_FOUND' : !depsInstalled ? 'DEPENDENCIES_NOT_INSTALLED' : 'SERVICE_STOPPED',
    };
  }

  async function start() {
    const cur = await status();
    if (cur.running) return { ok: true, ...cur };
    if (!cur.repoFound) return { ok: false, ...cur };
    if (!cur.depsInstalled) return { ok: false, ...cur };

    const port = cur.builtDist ? 4173 : 5173;
    const viteBin = path.join(cur.repoDir, 'node_modules', 'vite', 'bin', 'vite.js');
    const args = cur.builtDist
      ? [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort']
      : [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
    const targetUrl = `http://127.0.0.1:${port}`;
    try {
      child = spawn(process.execPath, args, {
        cwd: cur.repoDir,
        stdio: 'ignore',
        windowsHide: true,
      });
      childUrl = targetUrl;
      child.once('exit', () => { child = null; childUrl = null; });
    } catch (err) {
      return { ok: false, running: false, url: null, reason: err?.message || 'SPAWN_FAILED' };
    }
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (await probeUrl(targetUrl, 600)) return { ...(await status()), ok: true };
      await new Promise(r => setTimeout(r, 300));
    }
    return { ...(await status()), ok: false };
  }

  function stop() {
    if (child) {
      try { child.kill(); } catch {}
      child = null; childUrl = null;
    }
  }

  return { status, start, stop };
}

module.exports = { createGodsEyeBridge, findRepoDir };
