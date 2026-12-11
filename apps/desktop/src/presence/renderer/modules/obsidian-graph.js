'use strict';
// Shared Obsidian-style force-directed graph engine for DAMAR Presence.
// UMD module: runs in sandboxed Electron/browser iframes and Node unit tests.
// Zero external dependencies; strict FPS capping and automatic pause when hidden.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DamarObsidianGraph = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DEFAULT_CONFIG = Object.freeze({
    repulsion: 2600,
    softCore: 220,
    springK: 0.018,
    defaultRestLength: 88,
    centerPull: 0.0085,
    anchorPull: 0.055,
    damping: 0.85,
    maxSpeed: 8.5,
    driftAmp: 0.055,
    driftMinPeriodMs: 4800,
    driftMaxPeriodMs: 8600,
    pad: 28,
    warmupTicks: 34,
    activeFpsCap: 30,
    idleFpsCap: 20,
    pulseSpeed: 0.00055, // progress units per ms (~1.8s traverse)
  });

  function hashSeed(str) {
    const s = String(str ?? '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  function hexToRgba(hex, alpha) {
    const a = Math.max(0, Math.min(1, Number(alpha) || 0));
    if (typeof hex !== 'string') return `rgba(229, 193, 88, ${a})`;
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  function createForceSimulation(userConfig = {}) {
    const cfg = { ...DEFAULT_CONFIG, ...userConfig };
    const nodeMap = new Map();
    let nodes = [];
    let edges = [];
    let width = 640;
    let height = 420;
    let tickCount = 0;

    function resize(w, h) {
      const nextW = Math.max(120, Number(w) || 640);
      const nextH = Math.max(120, Number(h) || 420);
      if (nodes.length && (Math.abs(nextW - width) > 2 || Math.abs(nextH - height) > 2)) {
        const dx = (nextW - width) * 0.5;
        const dy = (nextH - height) * 0.5;
        for (const n of nodes) {
          n.x += dx;
          n.y += dy;
        }
      }
      width = nextW;
      height = nextH;
    }

    function setData(spec) {
      const rawNodes = Array.isArray(spec?.nodes) ? spec.nodes : [];
      const rawEdges = Array.isArray(spec?.edges) ? spec.edges : [];
      const cx = width * 0.5;
      const cy = height * 0.5;
      const firstBatch = nodeMap.size === 0;
      const nextIds = new Set();

      // Build neighbor lookup so new nodes spawn near an already-positioned neighbor
      const rawAdjacency = new Map();
      for (const e of rawEdges) {
        if (!e || !e.source || !e.target) continue;
        if (!rawAdjacency.has(e.source)) rawAdjacency.set(e.source, []);
        if (!rawAdjacency.has(e.target)) rawAdjacency.set(e.target, []);
        rawAdjacency.get(e.source).push(e.target);
        rawAdjacency.get(e.target).push(e.source);
      }

      const nextNodes = [];
      let spawnIndex = 0;
      for (const rn of rawNodes) {
        if (!rn || !rn.id) continue;
        const id = String(rn.id);
        if (nextIds.has(id)) continue;
        nextIds.add(id);

        const existing = nodeMap.get(id);
        const seed = hashSeed(id);
        if (existing) {
          existing.label = rn.label != null ? String(rn.label) : '';
          existing.group = rn.group || existing.group || 'default';
          existing.radius = Number(rn.radius) > 0 ? Number(rn.radius) : (existing.radius || 6);
          existing.color = rn.color || existing.color || '#e5c158';
          existing.active = Boolean(rn.active);
          existing.pulseColor = rn.pulseColor || rn.color || '#20E5A0';
          existing.faded = Boolean(rn.faded);
          existing.isCore = Boolean(rn.isCore);
          existing.labelAlways = Boolean(rn.labelAlways || rn.isCore || rn.active);
          existing.ringBias = typeof rn.ringBias === 'number' ? rn.ringBias : null;
          existing.data = rn.data !== undefined ? rn.data : existing.data;
          nextNodes.push(existing);
        } else {
          let x = cx;
          let y = cy;
          if (!rn.isCore) {
            // Try placing near an existing neighbor first
            let anchor = null;
            for (const nbId of (rawAdjacency.get(id) || [])) {
              const nb = nodeMap.get(nbId);
              if (nb) { anchor = nb; break; }
            }
            const golden = (spawnIndex + 1) * 2.399963229728653;
            spawnIndex += 1;
            const jitterR = anchor
              ? 44 + ((seed % 37) * 1.1)
              : (rn.ringBias != null ? rn.ringBias * Math.min(width, height) : (56 + Math.sqrt(spawnIndex) * 26));
            const ang = golden + ((seed % 628) / 1000);
            x = (anchor ? anchor.x : cx) + Math.cos(ang) * jitterR;
            y = (anchor ? anchor.y : cy) + Math.sin(ang) * jitterR;
          }
          const periodSpan = cfg.driftMaxPeriodMs - cfg.driftMinPeriodMs;
          const period = cfg.driftMinPeriodMs + (seed % Math.max(1, periodSpan));
          const node = {
            id,
            label: rn.label != null ? String(rn.label) : '',
            group: rn.group || 'default',
            radius: Number(rn.radius) > 0 ? Number(rn.radius) : 6,
            color: rn.color || '#e5c158',
            active: Boolean(rn.active),
            pulseColor: rn.pulseColor || rn.color || '#20E5A0',
            faded: Boolean(rn.faded),
            isCore: Boolean(rn.isCore),
            labelAlways: Boolean(rn.labelAlways || rn.isCore || rn.active),
            ringBias: typeof rn.ringBias === 'number' ? rn.ringBias : null,
            data: rn.data,
            x,
            y,
            vx: 0,
            vy: 0,
            pinned: false,
            seed,
            phaseX: ((seed & 0xffff) / 0xffff) * Math.PI * 2,
            phaseY: (((seed >>> 16) & 0xffff) / 0xffff) * Math.PI * 2,
            driftOmega: (Math.PI * 2) / period,
          };
          nodeMap.set(id, node);
          nextNodes.push(node);
        }
      }

      for (const oldId of [...nodeMap.keys()]) {
        if (!nextIds.has(oldId)) nodeMap.delete(oldId);
      }

      const nextEdges = [];
      for (const re of rawEdges) {
        if (!re || !re.source || !re.target) continue;
        const a = nodeMap.get(String(re.source));
        const b = nodeMap.get(String(re.target));
        if (!a || !b || a === b) continue;
        nextEdges.push({
          id: re.id || `${a.id}->${b.id}`,
          source: a,
          target: b,
          active: Boolean(re.active),
          faded: Boolean(re.faded),
          dashed: Boolean(re.dashed),
          restLength: Number(re.restLength) > 10 ? Number(re.restLength) : cfg.defaultRestLength,
          strength: Number(re.strength) > 0 ? Number(re.strength) : 1,
          color: re.color || null,
          pulseColor: re.pulseColor || '#20E5A0',
          pulseDir: re.pulseDir === -1 ? -1 : 1,
          width: Number(re.width) > 0 ? Number(re.width) : 1.15,
          seed: hashSeed(re.id || `${a.id}->${b.id}`),
        });
      }

      nodes = nextNodes;
      edges = nextEdges;

      if (firstBatch && nodes.length > 0 && cfg.warmupTicks > 0) {
        for (let i = 0; i < cfg.warmupTicks; i++) {
          step(16, i * 16);
        }
      }
    }

    function step(dtMs = 16, nowMs = 0) {
      const nCount = nodes.length;
      if (!nCount) return;
      const dtScale = Math.max(0.4, Math.min(2.0, dtMs / 16.67));
      const cx = width * 0.5;
      const cy = height * 0.5;
      const minDim = Math.min(width, height);
      const repScale = nCount > 36 ? 0.72 : (nCount > 20 ? 0.88 : 1.0);
      const repulsion = cfg.repulsion * repScale;

      // 1. Pairwise soft-core repulsion
      for (let i = 0; i < nCount; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nCount; j++) {
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) {
            dx = ((a.seed % 7) - 3) * 0.4 + 0.25;
            dy = ((b.seed % 7) - 3) * 0.4 - 0.25;
            d2 = dx * dx + dy * dy;
          }
          const dist = Math.sqrt(d2);
          const minSep = a.radius + b.radius + 14;
          const extra = dist < minSep ? (minSep - dist) * 0.22 : 0;
          const f = (repulsion / (d2 + cfg.softCore) + extra) * dtScale;
          const fx = (dx / dist) * f;
          const fy = (dy / dist) * f;
          if (!a.pinned) { a.vx -= fx; a.vy -= fy; }
          if (!b.pinned) { b.vx += fx; b.vy += fy; }
        }
      }

      // 2. Hooke's law spring attraction along edges
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        const a = e.source;
        const b = e.target;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.001;
        const targetLen = Math.min(e.restLength, minDim * 0.42);
        const disp = dist - targetLen;
        const f = disp * cfg.springK * e.strength * dtScale;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        if (!a.pinned) { a.vx += fx; a.vy += fy; }
        if (!b.pinned) { b.vx -= fx; b.vy -= fy; }
      }

      // 3. Center gravity + soft core anchor + gentle organic floating drift
      const damp = Math.pow(cfg.damping, dtScale);
      for (let i = 0; i < nCount; i++) {
        const n = nodes[i];
        if (n.pinned) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        const pull = n.isCore ? cfg.anchorPull : cfg.centerPull;
        n.vx += (cx - n.x) * pull * dtScale;
        n.vy += (cy - n.y) * pull * dtScale;

        // Subtle low-frequency living buoyancy ("melayang pelan, tidak kaku")
        const t = nowMs;
        const driftScale = n.isCore ? 0.32 : (n.active ? 1.25 : 1.0);
        n.vx += Math.sin(t * n.driftOmega + n.phaseX) * cfg.driftAmp * driftScale * dtScale;
        n.vy += Math.cos(t * n.driftOmega * 0.87 + n.phaseY) * cfg.driftAmp * driftScale * dtScale;

        n.vx *= damp;
        n.vy *= damp;

        const sp = Math.hypot(n.vx, n.vy);
        if (sp > cfg.maxSpeed) {
          n.vx = (n.vx / sp) * cfg.maxSpeed;
          n.vy = (n.vy / sp) * cfg.maxSpeed;
        }

        n.x += n.vx * dtScale;
        n.y += n.vy * dtScale;

        // Soft boundary cushion so nodes and labels remain comfortably inside stage
        const pad = cfg.pad + n.radius;
        const padBottom = pad + 14;
        if (n.x < pad) { n.x = pad; n.vx = Math.abs(n.vx) * 0.35; }
        else if (n.x > width - pad) { n.x = width - pad; n.vx = -Math.abs(n.vx) * 0.35; }
        if (n.y < pad) { n.y = pad; n.vy = Math.abs(n.vy) * 0.35; }
        else if (n.y > height - padBottom) { n.y = height - padBottom; n.vy = -Math.abs(n.vy) * 0.35; }
      }
      tickCount += 1;
    }

    function getNode(id) { return nodeMap.get(String(id)) || null; }

    function hitTest(wx, wy, extraPad = 7) {
      let best = null;
      let bestDist = Infinity;
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        const d = Math.hypot(n.x - wx, n.y - wy);
        const reach = n.radius + extraPad;
        if (d <= reach && d < bestDist) {
          best = n;
          bestDist = d;
        }
      }
      return best;
    }

    function hasActivePulse() {
      for (const n of nodes) if (n.active) return true;
      for (const e of edges) if (e.active) return true;
      return false;
    }

    return {
      resize,
      setData,
      step,
      getNode,
      hitTest,
      hasActivePulse,
      getNodes: () => nodes,
      getEdges: () => edges,
      getSize: () => ({ width, height }),
      getTickCount: () => tickCount,
      config: cfg,
    };
  }

  function mountObsidianGraph(canvas, opts = {}) {
    if (!canvas) return null;
    const sim = createForceSimulation(opts.physics || {});
    const onSelect = typeof opts.onSelect === 'function' ? opts.onSelect : null;
    const emptyText = typeof opts.emptyText === 'function' ? opts.emptyText : (() => String(opts.emptyText || ''));

    let width = 640;
    let height = 420;
    let dpr = 1;
    let viewX = 0;
    let viewY = 0;
    let zoom = 1;

    let hoveredNode = null;
    let selectedNodeId = null;
    let draggingNode = null;
    let panning = false;
    let dragStartScreen = null;
    let dragMoved = false;
    let panStartView = null;
    let lastPointerWorld = null;

    let rafId = 0;
    let lastDrawMs = 0;
    let lastStepMs = 0;
    let frameCount = 0;
    let pulseBeadsLastFrame = 0;
    let destroyed = false;
    let isVisible = typeof document !== 'undefined' ? !document.hidden : true;
    let isIntersecting = true;
    let reducedMotion = false;
    try {
      reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {}

    function screenToWorld(sx, sy) {
      const cx = width * 0.5;
      const cy = height * 0.5;
      return {
        x: (sx - cx - viewX) / zoom + cx,
        y: (sy - cy - viewY) / zoom + cy,
      };
    }

    function updateCanvasSize() {
      const rect = canvas.getBoundingClientRect();
      const w = Math.floor(rect.width);
      const h = Math.floor(rect.height);
      if (w < 10 || h < 10) {
        width = Math.max(0, w);
        height = Math.max(0, h);
        return false;
      }
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.floor(w * dpr);
      const ph = Math.floor(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      if (w !== width || h !== height) {
        width = w;
        height = h;
        sim.resize(w, h);
      }
      return true;
    }

    function drawFrame(nowMs) {
      if (!updateCanvasSize()) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const nodes = sim.getNodes();
      const edges = sim.getEdges();
      pulseBeadsLastFrame = 0;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      if (!nodes.length) {
        const msg = emptyText();
        if (msg) {
          ctx.fillStyle = 'rgba(166, 157, 142, 0.78)';
          ctx.font = '600 13px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(msg, width * 0.5, height * 0.5);
        }
        ctx.restore();
        frameCount += 1;
        return;
      }

      // Compute Obsidian hover neighborhood spotlight
      const focusNode = draggingNode || hoveredNode;
      let neighborIds = null;
      if (focusNode) {
        neighborIds = new Set([focusNode.id]);
        for (const e of edges) {
          if (e.source.id === focusNode.id) neighborIds.add(e.target.id);
          else if (e.target.id === focusNode.id) neighborIds.add(e.source.id);
        }
      }

      // Apply camera transform (pan + zoom around canvas center)
      ctx.translate(width * 0.5 + viewX, height * 0.5 + viewY);
      ctx.scale(zoom, zoom);
      ctx.translate(-width * 0.5, -height * 0.5);

      // 1. Draw connecting edges
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        const a = e.source;
        const b = e.target;
        const touchesFocus = focusNode ? (a.id === focusNode.id || b.id === focusNode.id) : false;
        const dimByHover = Boolean(focusNode && !touchesFocus);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        if (e.dashed) ctx.setLineDash([4, 4]);

        if (e.active) {
          const pCol = e.pulseColor || '#20E5A0';
          ctx.strokeStyle = hexToRgba(pCol, dimByHover ? 0.28 : 0.72);
          ctx.lineWidth = (e.width || 1.2) + 0.85;
          ctx.stroke();

          // Soft ambient glow along active transfer link
          ctx.strokeStyle = hexToRgba(pCol, dimByHover ? 0.08 : 0.22);
          ctx.lineWidth = (e.width || 1.2) + 4.2;
          ctx.stroke();
        } else if (touchesFocus) {
          ctx.strokeStyle = e.faded ? 'rgba(166, 157, 142, 0.55)' : 'rgba(249, 228, 152, 0.72)';
          ctx.lineWidth = (e.width || 1.1) + 0.55;
          ctx.stroke();
        } else {
          const baseAlpha = dimByHover ? 0.08 : (e.faded ? 0.20 : 0.28);
          ctx.strokeStyle = e.color ? hexToRgba(e.color, baseAlpha) : `rgba(212, 175, 55, ${baseAlpha})`;
          ctx.lineWidth = e.width || 1.1;
          ctx.stroke();
        }
        ctx.restore();

        // 2. Real-activity pulse flow ("aliran nadi") ONLY on active edges
        if (e.active && !reducedMotion) {
          const from = e.pulseDir < 0 ? b : a;
          const to = e.pulseDir < 0 ? a : b;
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 6) {
            const pCol = e.pulseColor || '#20E5A0';
            const beadCount = dist > 95 ? 3 : 2;
            const speed = sim.config.pulseSpeed;
            const phaseBase = (e.seed % 1000) / 1000;
            for (let k = 0; k < beadCount; k++) {
              const prog = ((nowMs * speed) + phaseBase + (k / beadCount)) % 1;
              const tailProg = Math.max(0, prog - 0.16);
              const hx = from.x + dx * prog;
              const hy = from.y + dy * prog;
              const tx = from.x + dx * tailProg;
              const ty = from.y + dy * tailProg;

              // Luminous trailing tail
              const grad = ctx.createLinearGradient(tx, ty, hx, hy);
              grad.addColorStop(0, hexToRgba(pCol, 0));
              grad.addColorStop(0.65, hexToRgba(pCol, dimByHover ? 0.35 : 0.75));
              grad.addColorStop(1, 'rgba(255, 253, 245, 0.96)');
              ctx.save();
              ctx.beginPath();
              ctx.moveTo(tx, ty);
              ctx.lineTo(hx, hy);
              ctx.strokeStyle = grad;
              ctx.lineWidth = 2.6;
              ctx.lineCap = 'round';
              ctx.stroke();

              // Bright packet core
              ctx.beginPath();
              ctx.arc(hx, hy, 2.7, 0, Math.PI * 2);
              ctx.fillStyle = '#fffdf5';
              ctx.fill();
              ctx.restore();
              pulseBeadsLastFrame += 1;
            }
          }
        }
      }

      // 3. Draw nodes (idle calm; active with soft radial heartbeat pulse)
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const isHovered = focusNode && focusNode.id === n.id;
        const isNeighbor = neighborIds ? neighborIds.has(n.id) : true;
        const isSelected = selectedNodeId != null && selectedNodeId === n.id;
        const dim = Boolean(focusNode && !isNeighbor);
        const r = n.radius + (isHovered ? 1.5 : 0);

        ctx.save();
        ctx.globalAlpha = dim ? 0.24 : (n.faded ? 0.42 : 0.98);

        // Active node heartbeat halo & expanding pulse ring (ZERO on idle nodes)
        if (n.active) {
          const pCol = n.pulseColor || n.color || '#20E5A0';
          const auraR = r + 14;
          const aura = ctx.createRadialGradient(n.x, n.y, r * 0.4, n.x, n.y, auraR);
          aura.addColorStop(0, hexToRgba(pCol, 0.46));
          aura.addColorStop(0.6, hexToRgba(pCol, 0.14));
          aura.addColorStop(1, hexToRgba(pCol, 0));
          ctx.beginPath();
          ctx.arc(n.x, n.y, auraR, 0, Math.PI * 2);
          ctx.fillStyle = aura;
          ctx.fill();

          if (!reducedMotion) {
            const wave = ((nowMs * 0.00075) + ((n.seed % 100) / 100)) % 1;
            const ringR = r + 2 + wave * 15;
            ctx.beginPath();
            ctx.arc(n.x, n.y, ringR, 0, Math.PI * 2);
            ctx.strokeStyle = hexToRgba(pCol, (1 - wave) * 0.72);
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }
        }

        // Main Obsidian node disc
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        if (n.isCore) {
          ctx.fillStyle = n.active ? 'rgba(32, 229, 160, 0.22)' : 'rgba(212, 175, 55, 0.20)';
          ctx.fill();
          ctx.strokeStyle = n.active ? '#20E5A0' : '#f9e498';
          ctx.lineWidth = n.active ? 2.2 : 1.6;
          ctx.stroke();
        } else {
          ctx.fillStyle = n.faded ? '#6e6659' : (n.active ? (n.pulseColor || n.color) : n.color);
          ctx.fill();
          if (isSelected || isHovered) {
            ctx.strokeStyle = '#fffdf5';
            ctx.lineWidth = 2;
            ctx.stroke();
          } else if (n.active) {
            ctx.strokeStyle = '#f9e498';
            ctx.lineWidth = 1.6;
            ctx.stroke();
          } else if (n.faded) {
            ctx.setLineDash([2, 2]);
            ctx.strokeStyle = '#a69d8e';
            ctx.lineWidth = 1;
            ctx.stroke();
          } else {
            ctx.strokeStyle = 'rgba(7, 7, 9, 0.72)';
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }

        // Labels: centered inside core node, crisp caption beside/below satellite nodes
        const showLabel = Boolean(
          n.label && (
            n.isCore ||
            n.active ||
            n.labelAlways ||
            isHovered ||
            isSelected ||
            (focusNode && isNeighbor) ||
            nodes.length <= 36 ||
            zoom >= 1.15
          )
        );
        if (showLabel) {
          ctx.textAlign = 'center';
          if (n.isCore) {
            ctx.fillStyle = '#faf6ee';
            ctx.font = '700 10.5px "Segoe UI", sans-serif';
            ctx.textBaseline = 'middle';
            ctx.fillText(n.label.slice(0, 14), n.x, n.y + 0.5);
          } else {
            ctx.fillStyle = (n.active || isHovered || isSelected)
              ? '#faf6ee'
              : (n.faded ? 'rgba(166, 157, 142, 0.62)' : 'rgba(250, 246, 238, 0.80)');
            ctx.font = ((n.active || isHovered || isSelected) ? '700 ' : '500 ') + '10px "Segoe UI", sans-serif';
            ctx.textBaseline = 'top';
            ctx.fillText(n.label.slice(0, 22), n.x, n.y + r + 5);
          }
        }
        ctx.restore();
      }

      ctx.restore();
      frameCount += 1;
    }

    function canAnimate() {
      return !destroyed && isVisible && isIntersecting && !reducedMotion && sim.getNodes().length > 0;
    }

    function loop(nowMs) {
      rafId = 0;
      if (!canAnimate()) return;

      const interacting = Boolean(draggingNode || hoveredNode || panning);
      const pulsing = sim.hasActivePulse();
      const fpsCap = (pulsing || interacting) ? sim.config.activeFpsCap : sim.config.idleFpsCap;
      const minInterval = 1000 / Math.max(1, fpsCap);

      if (nowMs - lastDrawMs >= minInterval - 1) {
        const dt = lastStepMs ? Math.min(48, Math.max(8, nowMs - lastStepMs)) : 16;
        lastStepMs = nowMs;
        lastDrawMs = nowMs;
        sim.step(dt, nowMs);
        drawFrame(nowMs);
      }

      if (canAnimate()) {
        rafId = requestAnimationFrame(loop);
      }
    }

    function ensureRunning() {
      if (destroyed) return;
      if (!canAnimate()) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        drawFrame(performance.now());
        return;
      }
      if (!rafId) {
        lastStepMs = 0;
        rafId = requestAnimationFrame(loop);
      }
    }

    function pause() {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    }

    // Pointer interaction (drag nodes, hover spotlight, click select, pan & zoom)
    canvas.style.cursor = 'grab';
    canvas.style.touchAction = 'none';

    function getLocalPointer(ev) {
      const rect = canvas.getBoundingClientRect();
      return { sx: ev.clientX - rect.left, sy: ev.clientY - rect.top };
    }

    const onPointerDown = (ev) => {
      if (ev.button !== 0) return;
      const { sx, sy } = getLocalPointer(ev);
      const wpt = screenToWorld(sx, sy);
      const hit = sim.hitTest(wpt.x, wpt.y, 8 / zoom);
      dragStartScreen = { sx, sy };
      dragMoved = false;
      lastPointerWorld = wpt;
      if (hit) {
        draggingNode = hit;
        hit.pinned = true;
        hit.vx = 0;
        hit.vy = 0;
        hoveredNode = hit;
        canvas.style.cursor = 'grabbing';
        try { canvas.setPointerCapture(ev.pointerId); } catch {}
        drawFrame(performance.now());
        ensureRunning();
      } else {
        panning = true;
        panStartView = { x: viewX, y: viewY };
        canvas.style.cursor = 'grabbing';
        try { canvas.setPointerCapture(ev.pointerId); } catch {}
      }
    };

    const onPointerMove = (ev) => {
      const { sx, sy } = getLocalPointer(ev);
      const wpt = screenToWorld(sx, sy);
      if (draggingNode) {
        if (dragStartScreen && Math.hypot(sx - dragStartScreen.sx, sy - dragStartScreen.sy) > 4) {
          dragMoved = true;
        }
        const prev = lastPointerWorld || wpt;
        draggingNode.x = wpt.x;
        draggingNode.y = wpt.y;
        draggingNode.vx = (wpt.x - prev.x) * 0.45;
        draggingNode.vy = (wpt.y - prev.y) * 0.45;
        lastPointerWorld = wpt;
        drawFrame(performance.now());
        return;
      }
      if (panning && dragStartScreen && panStartView) {
        const dx = sx - dragStartScreen.sx;
        const dy = sy - dragStartScreen.sy;
        if (Math.hypot(dx, dy) > 4) dragMoved = true;
        viewX = panStartView.x + dx;
        viewY = panStartView.y + dy;
        drawFrame(performance.now());
        return;
      }
      const hit = sim.hitTest(wpt.x, wpt.y, 7 / zoom);
      if (hit !== hoveredNode) {
        hoveredNode = hit;
        canvas.style.cursor = hit ? 'pointer' : 'grab';
        if (reducedMotion) drawFrame(performance.now());
      }
    };

    const onPointerUp = (ev) => {
      if (draggingNode) {
        const released = draggingNode;
        released.pinned = false;
        draggingNode = null;
        canvas.style.cursor = hoveredNode ? 'pointer' : 'grab';
        try { canvas.releasePointerCapture(ev.pointerId); } catch {}
        if (!dragMoved) {
          selectedNodeId = released.id;
          if (onSelect) onSelect(released);
          drawFrame(performance.now());
        }
      } else if (panning) {
        panning = false;
        canvas.style.cursor = 'grab';
        try { canvas.releasePointerCapture(ev.pointerId); } catch {}
        if (!dragMoved) {
          selectedNodeId = null;
          if (onSelect) onSelect(null);
          drawFrame(performance.now());
        }
      }
    };

    const onPointerLeave = () => {
      if (!draggingNode && !panning && hoveredNode) {
        hoveredNode = null;
        canvas.style.cursor = 'grab';
        if (reducedMotion) drawFrame(performance.now());
      }
    };

    const onWheel = (ev) => {
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.1 : 0.91;
      zoom = Math.max(0.55, Math.min(2.2, zoom * factor));
      drawFrame(performance.now());
    };

    const onDblClick = () => {
      viewX = 0;
      viewY = 0;
      zoom = 1;
      drawFrame(performance.now());
    };

    const onVisChange = () => {
      isVisible = !document.hidden;
      if (isVisible) ensureRunning();
      else pause();
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDblClick);
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', pause);

    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => {
        const ok = updateCanvasSize();
        if (ok) {
          drawFrame(performance.now());
          ensureRunning();
        } else {
          pause();
        }
      });
      ro.observe(canvas);
    }

    let io = null;
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver((entries) => {
        const e = entries[0];
        isIntersecting = Boolean(e && e.isIntersecting);
        if (isIntersecting) ensureRunning();
        else pause();
      }, { threshold: 0.01 });
      io.observe(canvas);
    }

    const controller = {
      setData(spec) {
        updateCanvasSize();
        sim.setData(spec);
        drawFrame(performance.now());
        ensureRunning();
      },
      redraw() {
        drawFrame(performance.now());
      },
      setSelectedId(id) {
        selectedNodeId = id;
        drawFrame(performance.now());
      },
      getStats() {
        const ns = sim.getNodes();
        const es = sim.getEdges();
        const activeNodes = ns.filter(n => n.active).map(n => ({ id: n.id, label: n.label }));
        const idleNodes = ns.filter(n => !n.active).map(n => ({ id: n.id, label: n.label }));
        const activeEdges = es.filter(e => e.active).map(e => e.id);
        return {
          nodeCount: ns.length,
          edgeCount: es.length,
          activeNodeCount: activeNodes.length,
          idleNodeCount: idleNodes.length,
          activeEdgeCount: activeEdges.length,
          activeNodes,
          idleNodes,
          activeEdges,
          pulsing: sim.hasActivePulse(),
          paused: rafId === 0,
          isVisible,
          isIntersecting,
          reducedMotion,
          fpsCap: sim.hasActivePulse() ? sim.config.activeFpsCap : sim.config.idleFpsCap,
          frameCount,
          tickCount: sim.getTickCount(),
          pulseBeadsLastFrame,
          nodes: ns.map(n => ({ id: n.id, label: n.label, x: Math.round(n.x * 10) / 10, y: Math.round(n.y * 10) / 10, active: n.active, isCore: n.isCore })),
        };
      },
      destroy() {
        destroyed = true;
        pause();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('dblclick', onDblClick);
        document.removeEventListener('visibilitychange', onVisChange);
        window.removeEventListener('pagehide', pause);
        if (ro) ro.disconnect();
        if (io) io.disconnect();
      },
    };

    try { window.__DAMAR_GRAPH__ = controller; } catch {}
    return controller;
  }

  return Object.freeze({
    DEFAULT_CONFIG,
    hashSeed,
    createForceSimulation,
    mountObsidianGraph,
  });
});
