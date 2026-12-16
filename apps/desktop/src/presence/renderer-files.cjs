'use strict';
// Fixed allowlist of renderer files served on the private damar-presence:// scheme. The Owner page
// (renderer/idle_present.html) is C/ui-prototypes/w5/idle_present.html (sha 574d3cae...) with only the hard-coded personal
// name removed (the greeting comes from Core presence.displayName) and the retired CC2 link pointed at DAMAR Control; the product scripts are
// appended before </body> at serve time, exactly as the prototype server injected its adapters.
const fs = require('node:fs'), path = require('node:path');

const ROOT = path.join(__dirname, 'renderer');
const SCHEME = 'damar-presence';
const ENTRY = `${SCHEME}://app/idle_present`;
const OWNER_SHA256 = '744d2065290df2721d0f947191c5de8867f2dfdbf8eb83c3a6c9d5e595b25e5b';
const INJECT = ['presence-i18n.js', 'modules/module-mappers.js', 'damar-island-fsm.js', 'argon-character-engine.js', 'vendor/three.min.js', 'vendor/GLTFLoader.js', 'vendor/SkeletonUtils.js', 'damar-notch-3d.js', 'damar-notch-behavior.js', 'damar-island.js', 'damar-notch-moci.js', 'damar-notch-video-character.js', 'presence-voice-capture.js', 'presence-adapter.js', 'presence-onboarding.js']
  .map(f => `<script src="/${f}" defer></script>`).join('');
const FILES = Object.freeze({
  '/damar-island-fsm.js': 'damar-island-fsm.js', '/argon-character-engine.js': 'argon-character-engine.js',
  '/damar-island.js': 'damar-island.js', '/damar-notch-character.js': 'damar-notch-character.js', '/presence-adapter.js': 'presence-adapter.js', '/presence-i18n.js': 'presence-i18n.js', '/damar-notch-behavior.js': 'damar-notch-behavior.js', '/damar-notch-rig-data.js': 'damar-notch-rig-data.js', '/presence-onboarding.js': 'presence-onboarding.js',
  // OE-19 microphone capture (getUserMedia -> 16 kHz PCM16 WAV -> Core whisper.cpp over the IPC bridge).
  '/presence-voice-capture.js': 'presence-voice-capture.js',
  // Damar Notch 3D stage (feat/notch-3d-base): vendored three.js r147 (MIT, see THIRD_PARTY_NOTICES.md) +
  // the stage module + the Owner's base model. The GLB route names the asset on the allowlist; the sandboxed
  // renderer itself receives the bytes over the IPC bridge (scheme fetch is disabled by design).
  '/vendor/three.min.js': 'vendor/three.min.js', '/vendor/GLTFLoader.js': 'vendor/GLTFLoader.js', '/vendor/SkeletonUtils.js': 'vendor/SkeletonUtils.js', '/damar-notch-3d.js': 'damar-notch-3d.js',
  // Interim 2D character (Owner-supplied Moci, 2026-11-25): registers itself with the island slot.
  '/damar-notch-moci.js': 'damar-notch-moci.js',
  // Owner's own character (2026-12-02): video character module + alpha WebM clips, registered after Moci so it wins the slot.
  '/damar-notch-video-character.js': 'damar-notch-video-character.js',
  '/notch-char/intro.webp': 'notch-char/intro.webp', '/notch-char/poster.png': 'notch-char/poster.png',
  '/notch-char/expr-01.webp': 'notch-char/expr-01.webp',
  '/notch-char/expr-02.webp': 'notch-char/expr-02.webp',
  '/notch-char/expr-03.webp': 'notch-char/expr-03.webp',
  '/notch-char/expr-04.webp': 'notch-char/expr-04.webp',
  '/notch-char/expr-05.webp': 'notch-char/expr-05.webp',
  '/notch-char/expr-06.webp': 'notch-char/expr-06.webp',
  '/notch-char/expr-07.webp': 'notch-char/expr-07.webp',
  '/notch-char/expr-08.webp': 'notch-char/expr-08.webp',
  '/notch-char/expr-09.webp': 'notch-char/expr-09.webp',
  '/notch-char/expr-10.webp': 'notch-char/expr-10.webp',
  '/notch-char/costume-chef.webp': 'notch-char/costume-chef.webp',
  '/notch-char/costume-hacker.webp': 'notch-char/costume-hacker.webp',
  '/notch-char/costume-matadewa.webp': 'notch-char/costume-matadewa.webp',
  '/notch-char/costume-detective.webp': 'notch-char/costume-detective.webp',
  '/notch-char/intro.mp3': 'notch-char/intro.mp3',
  '/notch-char/expr-01.mp3': 'notch-char/expr-01.mp3', '/notch-char/expr-02.mp3': 'notch-char/expr-02.mp3',
  '/notch-char/expr-03.mp3': 'notch-char/expr-03.mp3', '/notch-char/expr-04.mp3': 'notch-char/expr-04.mp3',
  '/notch-char/expr-05.mp3': 'notch-char/expr-05.mp3', '/notch-char/expr-06.mp3': 'notch-char/expr-06.mp3',
  '/notch-char/expr-07.mp3': 'notch-char/expr-07.mp3', '/notch-char/expr-08.mp3': 'notch-char/expr-08.mp3',
  '/notch-char/expr-09.mp3': 'notch-char/expr-09.mp3', '/notch-char/expr-10.mp3': 'notch-char/expr-10.mp3',
  '/notch-char/costume-chef.mp3': 'notch-char/costume-chef.mp3', '/notch-char/costume-hacker.mp3': 'notch-char/costume-hacker.mp3',
  '/notch-char/costume-matadewa.mp3': 'notch-char/costume-matadewa.mp3', '/notch-char/costume-detective.mp3': 'notch-char/costume-detective.mp3',
  '/notch-char-audio.js': 'notch-char-audio.js',
  '/notch-3d/damar-notch-base-3d.glb': 'argon-assets/visuals/notch-3d/damar-notch-base-3d.glb',
  // Damar Notch v3 sprite stage (approved glossy art, WebP).
  '/notch-v3/expr-happy.webp': 'argon-assets/visuals/notch-v3/expr-happy.webp', '/notch-v3/expr-alert.webp': 'argon-assets/visuals/notch-v3/expr-alert.webp', '/notch-v3/expr-thinking.webp': 'argon-assets/visuals/notch-v3/expr-thinking.webp', '/notch-v3/expr-recovering.webp': 'argon-assets/visuals/notch-v3/expr-recovering.webp', '/notch-v3/expr-surprised.webp': 'argon-assets/visuals/notch-v3/expr-surprised.webp',
  '/notch-v3/costume-chef.webp': 'argon-assets/visuals/notch-v3/costume-chef.webp', '/notch-v3/costume-hacker.webp': 'argon-assets/visuals/notch-v3/costume-hacker.webp', '/notch-v3/costume-engineer.webp': 'argon-assets/visuals/notch-v3/costume-engineer.webp', '/notch-v3/costume-detective.webp': 'argon-assets/visuals/notch-v3/costume-detective.webp', '/notch-v3/costume-artist.webp': 'argon-assets/visuals/notch-v3/costume-artist.webp', '/notch-v3/costume-matadewa.webp': 'argon-assets/visuals/notch-v3/costume-matadewa.webp',
  // Cinzel / Cinzel Decorative bundled locally (SIL OFL 1.1, licenses next to the fonts) instead of Google Fonts.
  '/fonts/Cinzel-VariableFont_wght.ttf': 'fonts/Cinzel-VariableFont_wght.ttf', '/fonts/CinzelDecorative-Bold.ttf': 'fonts/CinzelDecorative-Bold.ttf',
  '/damaricon-clean.PNG': 'damaricon-clean.png', '/damaricon-clean.png': 'damaricon-clean.png',
  // Rebuilt Presence module stages (served on damar-presence://app/modules/* with strict connect-src 'none').
  '/modules/module-shell.css': 'modules/module-shell.css',
  '/modules/module-shell.js': 'modules/module-shell.js',
  '/modules/module-mappers.js': 'modules/module-mappers.js',
  '/modules/obsidian-graph.js': 'modules/obsidian-graph.js',
  '/modules/memory.html': 'modules/memory.html',
  '/modules/authority.html': 'modules/authority.html',
  '/modules/models.html': 'modules/models.html',
  '/modules/capabilities.html': 'modules/capabilities.html',
  '/modules/devices.html': 'modules/devices.html',
  '/modules/diagnostics.html': 'modules/diagnostics.html',
  '/modules/voice.html': 'modules/voice.html',
  '/modules/missions.html': 'modules/missions.html',
  '/modules/automation.html': 'modules/automation.html',
  '/modules/finance.html': 'modules/finance.html',
  '/modules/code.html': 'modules/code.html',
  '/modules/damar_project_Dashboard.html': 'modules/damar_project_Dashboard.html',
  '/modules/damar_project_3d.html': 'modules/damar_project_3d.html',
  '/modules/projects-tailwind.css': 'modules/projects-tailwind.css',
  '/modules/assets/foundry-low.js': 'modules/assets/foundry-low.js',
  '/modules/assets/portrait-mesh.js': 'modules/assets/portrait-mesh.js',
  '/modules/projects-motion.js': 'modules/projects-motion.js',
  '/modules/projects-wardrobe.js': 'modules/projects-wardrobe.js',
  '/modules/projects-portraits.js': 'modules/projects-portraits.js',
  '/modules/projects-icons.js': 'modules/projects-icons.js',
  '/modules/projects-postprocessing.js': 'modules/projects-postprocessing.js',
  '/modules/projects-audio.js': 'modules/projects-audio.js',
  '/modules/assets/foundry_models.js': 'modules/assets/foundry_models.js',
  '/modules/assets/pbr_textures.js': 'modules/assets/pbr_textures.js',
  '/modules/assets/floor.glb': 'modules/assets/floor.glb',
  '/modules/assets/forge.glb': 'modules/assets/forge.glb',
  '/modules/assets/gate.glb': 'modules/assets/gate.glb',
  '/modules/assets/hero.glb': 'modules/assets/hero.glb',
  '/modules/assets/mcp.glb': 'modules/assets/mcp.glb',
  '/modules/assets/pillar.glb': 'modules/assets/pillar.glb',
  '/modules/assets/throne.glb': 'modules/assets/throne.glb',
});
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.ttf': 'font/ttf', '.html': 'text/html; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.glb': 'model/gltf-binary' };
// No network from the renderer: all Core data arrives over the allowlisted IPC bridge. The Owner page's own Google
// Fonts <link> is blocked here on purpose (privacy/offline); the same families are served from /fonts.
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'self' http://127.0.0.1:*; object-src 'none'";
const HEADERS = Object.freeze({ 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });

function ownerPage() { return fs.readFileSync(path.join(ROOT, 'idle_present.html'), 'utf8').replace(/<\/body\s*>/i, `${INJECT}</body>`); }

// Returns { status, type, body } for a damar-presence:// URL; anything off the allowlist is 404.
function resolve(rawUrl) {
  let url; try { url = new URL(rawUrl); } catch { return { status: 400 }; }
  if (url.protocol !== SCHEME + ':' || url.host !== 'app' || url.search || url.username) return { status: 404 };
  if (url.pathname === '/idle_present') return { status: 200, type: TYPES['.html'], body: Buffer.from(ownerPage(), 'utf8') };
  let file = FILES[url.pathname];
  // The character engine loads its approved sprite from the prototype's absolute path; map it to the local copy.
  const asset = /^\/__preview-adapters\/argon-assets\/(visuals\/[a-z0-9_]+\.png)$/.exec(url.pathname);
  if (!file && asset) file = path.join('argon-assets', asset[1]);
  // Damar Notch rig parts (NOTCH-RIG-HIDUP): /notch-rig/<key>/<part>.webp -
  // strict character classes only, so no traversal or arbitrary file reads.
  const rig = /^\/notch-rig\/([a-z]+)\/([a-z0-9_-]+\.webp)$/.exec(url.pathname);
  if (!file && rig) file = path.join('argon-assets', 'visuals', 'notch-rig', rig[1], rig[2]);
  if (!file) return { status: 404 };
  const full = path.join(ROOT, file);
  if (!full.startsWith(ROOT + path.sep) || !fs.existsSync(full)) return { status: 404 };
  return { status: 200, type: TYPES[path.extname(full).toLowerCase()] || 'application/octet-stream', body: fs.readFileSync(full) };
}

module.exports = { resolve, ownerPage, SCHEME, ENTRY, CSP, HEADERS, INJECT, ROOT, OWNER_SHA256 };
