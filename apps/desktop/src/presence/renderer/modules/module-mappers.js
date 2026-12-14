'use strict';
// Pure data mappers for DAMAR Presence rebuilt modules (UMD: works in Node tests & browser iframes).
// Hard rule: real Core/Damar data only. Never invent numbers, events, or nodes.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DamarModuleMappers = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function parseTs(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim()) {
      // SQLite datetime('now') uses 'YYYY-MM-DD HH:MM:SS' in UTC
      const norm = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v.trim()) ? v.trim().replace(' ', 'T') + 'Z' : v.trim();
      const ms = Date.parse(norm);
      if (Number.isFinite(ms)) return ms;
    }
    return null;
  }

  function ageMs(ts, now) {
    const ms = parseTs(ts);
    return ms == null ? null : Math.max(0, now - ms);
  }

  // Real-Core live activity pulse window (ms): keeps a brief visible transfer
  // pulse for fast tool/memory/model events, then settles cleanly to idle.
  const ACTIVE_PULSE_WINDOW_MS = 15000;

  function computeTurnActivity(truth, now = Date.now()) {
    const events = Array.isArray(truth?.activityEvents) ? truth.activityEvents : [];
    const activeTurns = Number(truth?.presence?.activity?.activeTurns || 0);
    const activePandawaRuns = Number(truth?.presence?.activity?.activePandawaRuns || 0);
    const finalizedTurns = new Set();
    const startedTurns = new Set();
    const recentTurnIds = new Set();
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.turnId && ev.kind === 'final') finalizedTurns.add(ev.turnId);
      if (ev.turnId && ev.kind === 'turn_start') startedTurns.add(ev.turnId);
      const t = parseTs(ev.at);
      if (ev.turnId && t != null && now - t >= 0 && now - t <= ACTIVE_PULSE_WINDOW_MS && ev.kind !== 'final') {
        recentTurnIds.add(ev.turnId);
      }
    }
    const openTurns = new Set();
    for (const tid of startedTurns) {
      if (!finalizedTurns.has(tid) && (activeTurns > 0 || activePandawaRuns > 0 || recentTurnIds.has(tid))) {
        openTurns.add(tid);
      }
    }
    const isFresh = (ts) => {
      const ms = parseTs(ts);
      return ms != null && now - ms >= 0 && now - ms <= ACTIVE_PULSE_WINDOW_MS;
    };
    const isEventActive = (ev) => {
      if (!ev || ev.kind === 'final') return false;
      if (ev.turnId && openTurns.has(ev.turnId)) return true;
      return isFresh(ev.at);
    };
    return { events, activeTurns, activePandawaRuns, openTurns, finalizedTurns, recentTurnIds, isFresh, isEventActive };
  }

  // =========================================================================
  // WAVE A — MODULE 1: MEMORY (Zep/Graphiti bi-temporal + Park reflection tree + CLS replay queue)
  // =========================================================================
  function mapMemory(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const stats = truth?.extras?.memory || null;
    const graph = truth?.extras?.memoryGraph || null;
    const fetchedAt = parseTs(graph?.fetchedAt) || parseTs(truth?.presence?.asOf) || null;

    const rawMems = Array.isArray(graph?.memories) ? graph.memories : [];
    const rawEnts = Array.isArray(graph?.entities) ? graph.entities : [];
    const rawRels = Array.isArray(graph?.relations) ? graph.relations : [];
    const rawEdges = Array.isArray(graph?.edges) ? graph.edges : [];
    const rawLinks = Array.isArray(graph?.memoryEntities) ? graph.memoryEntities : [];

    const memories = rawMems.map(m => {
      const occurredAt = parseTs(m.occurred_at) || parseTs(m.created_at) || null;
      const createdAt = parseTs(m.created_at) || occurredAt;
      const validUntil = parseTs(m.valid_until);
      const supersededBy = m.superseded_by != null ? Number(m.superseded_by) : null;
      return {
        id: Number(m.id),
        type: String(m.type || 'episodic'),
        content: String(m.content || ''),
        summary: m.summary ? String(m.summary) : null,
        source: String(m.source || 'system'),
        importance: typeof m.importance === 'number' ? m.importance : 0.5,
        confidence: typeof m.confidence === 'number' ? m.confidence : 1.0,
        occurredAt,
        createdAt,
        lastRecalledAt: parseTs(m.last_recalled_at),
        recallCount: Number(m.recall_count || 0),
        validUntil,
        supersededBy,
        pinned: Boolean(m.pinned),
      };
    });

    // Determine invalidation timestamp for superseded memories from their superseding memory's createdAt
    const memById = new Map(memories.map(m => [m.id, m]));
    for (const m of memories) {
      if (m.supersededBy != null) {
        const repl = memById.get(m.supersededBy);
        m.invalidAt = repl?.createdAt || m.validUntil || m.createdAt;
      } else if (m.validUntil != null && m.validUntil <= now) {
        m.invalidAt = m.validUntil;
      } else {
        m.invalidAt = null;
      }
    }

    const entities = rawEnts.map(e => ({
      id: Number(e.id),
      kind: String(e.kind || 'other'),
      name: String(e.name || ''),
      importance: typeof e.importance === 'number' ? e.importance : 0.5,
      confidence: typeof e.confidence === 'number' ? e.confidence : 1.0,
      firstSeenAt: parseTs(e.first_seen_at) || parseTs(e.created_at),
      lastSeenAt: parseTs(e.last_seen_at) || parseTs(e.created_at),
      mergedInto: e.merged_into != null ? Number(e.merged_into) : null,
    }));

    const edges = rawEdges.map(ed => ({
      id: Number(ed.id),
      subject: String(ed.subject || ''),
      predicate: String(ed.predicate || ''),
      object: String(ed.object || ''),
      confidence: typeof ed.confidence === 'number' ? ed.confidence : 1.0,
      source: String(ed.source || 'damar'),
      validFrom: parseTs(ed.valid_from) || parseTs(ed.recorded_at),
      validTo: parseTs(ed.valid_to),
      recordedAt: parseTs(ed.recorded_at) || parseTs(ed.valid_from),
      supersededAt: parseTs(ed.superseded_at),
    }));

    const relations = rawRels.map(r => ({
      id: Number(r.id),
      fromId: Number(r.from_id),
      toId: Number(r.to_id),
      fromName: r.from_name ? String(r.from_name) : '#' + r.from_id,
      toName: r.to_name ? String(r.to_name) : '#' + r.to_id,
      relation: String(r.relation || ''),
      confidence: typeof r.confidence === 'number' ? r.confidence : 1.0,
      createdAt: parseTs(r.created_at),
    }));

    // Time bounds across all real records for the bi-temporal time slider
    const allTs = [];
    for (const m of memories) { if (m.occurredAt) allTs.push(m.occurredAt); if (m.createdAt) allTs.push(m.createdAt); }
    for (const e of entities) { if (e.firstSeenAt) allTs.push(e.firstSeenAt); if (e.lastSeenAt) allTs.push(e.lastSeenAt); }
    for (const ed of edges) { if (ed.validFrom) allTs.push(ed.validFrom); if (ed.supersededAt) allTs.push(ed.supersededAt); }
    for (const r of relations) { if (r.createdAt) allTs.push(r.createdAt); }
    const minTs = allTs.length ? Math.min(...allTs) : null;
    const maxTs = allTs.length ? Math.max(...allTs, now) : null;

    // Fast episodic vs Slow consolidated layers (Kumaran CLS + Park reflection tree)
    const episodic = memories.filter(m => m.type === 'episodic');
    const consolidated = memories.filter(m => m.type !== 'episodic');

    // CLS Replay Queue: active episodic memories (not superseded, not expired) ranked by importance + recall + recency
    const replayQueue = episodic
      .filter(m => m.supersededBy == null && (m.validUntil == null || m.validUntil > now))
      .map(m => {
        const recencyHours = m.occurredAt ? Math.max(0, (now - m.occurredAt) / 3600000) : 999;
        const recencyScore = Math.exp(-recencyHours / 48);
        const priority = Math.round((m.importance * 0.55 + Math.min(1, m.recallCount / 5) * 0.2 + recencyScore * 0.25) * 100) / 100;
        return { ...m, replayPriority: priority };
      })
      .sort((a, b) => b.replayPriority - a.replayPriority)
      .slice(0, 12);

    // Recent growth trend (last 24h vs total)
    const dayAgo = now - 86400000;
    const added24h = memories.filter(m => (m.createdAt || 0) >= dayAgo).length;

    const totalMemories = stats?.memories != null ? Number(stats.memories) : memories.length;
    const totalEntities = stats?.entities != null ? Number(stats.entities) : entities.length;
    const totalDocuments = stats?.documents != null ? Number(stats.documents) : 0;
    const embeddingsAvailable = Boolean(stats?.embeddings);

    const memoryEntities = rawLinks.map(l => ({ memoryId: Number(l.memory_id), entityId: Number(l.entity_id), role: String(l.role || 'mentions') }));

    // Real Core activity pulse for Memory graph (never fabricated):
    // 1. Live activity events: memory_recall / memory_write (IDs from Core)
    // 2. Fresh SQLite timestamps: lastRecalledAt / createdAt / recordedAt within ACTIVE_PULSE_WINDOW_MS
    const turnAct = computeTurnActivity(truth, now);
    const activeMemoryIds = new Set();
    const activeEntityIds = new Set();
    const activeEdgeIds = new Set();
    const activeTripleNames = new Set();
    for (const ev of turnAct.events) {
      if (!ev || !turnAct.isEventActive(ev)) continue;
      if ((ev.kind === 'memory_recall' || ev.kind === 'memory_write') && Array.isArray(ev.memoryIds)) {
        for (const id of ev.memoryIds) {
          const nId = Number(id);
          if (Number.isSafeInteger(nId)) activeMemoryIds.add(nId);
        }
      }
    }
    for (const m of memories) {
      if (turnAct.isFresh(m.lastRecalledAt) || turnAct.isFresh(m.createdAt)) {
        activeMemoryIds.add(m.id);
      }
    }
    if (activeMemoryIds.size > 0) {
      for (const l of memoryEntities) {
        if (activeMemoryIds.has(l.memoryId)) activeEntityIds.add(l.entityId);
      }
    }
    for (const e of entities) {
      if (turnAct.isFresh(e.lastSeenAt) && (activeMemoryIds.size > 0 || turnAct.activeTurns > 0 || turnAct.openTurns.size > 0)) {
        activeEntityIds.add(e.id);
      }
    }
    const activeEntNames = new Set(
      entities.filter(e => activeEntityIds.has(e.id)).map(e => e.name.toLowerCase())
    );
    for (const ed of edges) {
      if (turnAct.isFresh(ed.recordedAt) || activeEntNames.has(ed.subject.toLowerCase()) || activeEntNames.has(ed.object.toLowerCase())) {
        if (turnAct.isFresh(ed.recordedAt)) {
          activeTripleNames.add(ed.subject.toLowerCase());
          activeTripleNames.add(ed.object.toLowerCase());
        }
        activeEdgeIds.add(ed.id);
      }
    }

    return {
      connected,
      fetchedAt,
      ageMs: ageMs(fetchedAt, now),
      dbAvailable: graph?.available === true,
      dbReason: graph?.reason || null,
      stats: { memories: totalMemories, entities: totalEntities, documents: totalDocuments, embeddings: embeddingsAvailable },
      added24h,
      timeRange: { minTs, maxTs },
      memories,
      episodic,
      consolidated,
      entities,
      relations,
      edges,
      memoryEntities,
      replayQueue,
      invalidatedCount: memories.filter(m => m.invalidAt != null).length + edges.filter(ed => ed.supersededAt != null || ed.validTo != null).length,
      activity: {
        pulsing: activeMemoryIds.size > 0 || activeEntityIds.size > 0 || activeEdgeIds.size > 0,
        activeMemoryIds: [...activeMemoryIds],
        activeEntityIds: [...activeEntityIds],
        activeEdgeIds: [...activeEdgeIds],
        activeTripleNames: [...activeTripleNames],
      },
      empty: totalMemories === 0 && totalEntities === 0 && edges.length === 0,
    };
  }

  // Filter bi-temporal graph at a given replay timestamp `atTs` (Zep/Graphiti)
  function sliceMemoryAt(memModel, atTs) {
    const t = typeof atTs === 'number' && Number.isFinite(atTs) ? atTs : Date.now();
    const memories = (memModel.memories || [])
      .filter(m => (m.createdAt || m.occurredAt || 0) <= t)
      .map(m => ({
        ...m,
        invalidatedAtSlice: (m.invalidAt != null && m.invalidAt <= t) || (m.validUntil != null && m.validUntil <= t),
      }));
    const entities = (memModel.entities || [])
      .filter(e => (e.firstSeenAt || 0) <= t)
      .map(e => ({ ...e, merged: e.mergedInto != null }));
    const edges = (memModel.edges || [])
      .filter(ed => (ed.recordedAt || ed.validFrom || 0) <= t)
      .map(ed => ({
        ...ed,
        invalidatedAtSlice: (ed.supersededAt != null && ed.supersededAt <= t) || (ed.validTo != null && ed.validTo <= t),
      }));
    const relations = (memModel.relations || []).filter(r => (r.createdAt || 0) <= t);
    return { atTs: t, memories, entities, edges, relations };
  }

  function cardSummaryMemory(truth, now = Date.now()) {
    const m = mapMemory(truth, now);
    if (!m.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (m.empty) return { primary: '0 memori', trend: '0 baru / 24j', status: m.dbAvailable ? 'Kosong' : 'Store belum siap', tone: 'muted' };
    const trend = m.added24h > 0 ? `+${m.added24h} / 24j` : `${m.stats.entities} entitas`;
    const status = m.stats.embeddings ? 'Store + Embed' : 'Store Aktif';
    return { primary: `${m.stats.memories} memori`, trend, status, tone: 'ok' };
  }

  // =========================================================================
  // WAVE A — MODULE 2: AUTHORITY (Bainbridge anti-rubber-stamp + Lee & See triad)
  // =========================================================================
  const RUBBER_STAMP_THRESHOLD_MS = 1500;
  const GATE_PURPOSE = {
    mandat: {
      label: 'Mandat',
      process: 'Langkah biasa berjalan atas mandat pemilik; kartu izin muncul untuk kredensial, penghapusan, target computer use, dan plugin pengubah.',
      purpose: 'Menjaga kendali manusia pada aksi berisiko tinggi tanpa membanjiri persetujuan rutin.',
    },
    tanya: {
      label: 'Tanya Semua',
      process: 'Setiap aksi berkonsekuensi menahan eksekusi hingga pemilik memberi keputusan eksplisit.',
      purpose: 'Pengawasan ketat untuk lingkungan sensitif atau audit langkah demi langkah.',
    },
    nonaktif: {
      label: 'Gate Nonaktif',
      process: 'Kartu izin dilewati (otomatis "once"), tetap dicatat di riwayat; sandbox dan protected-path tetap berlaku.',
      purpose: 'Mode tanpa jeda prompt — risiko pengawasan pasif (Bainbridge) lebih tinggi.',
    },
    'read-only': {
      label: 'Read-Only',
      process: 'Seluruh panggilan berkonsekuensi ditolak otomatis tanpa kartu izin.',
      purpose: 'Isolasi penuh untuk inspeksi baca-saja.',
    },
  };

  function mapAuthority(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const asOf = parseTs(truth?.presence?.asOf);
    const rawAutonomy = String(truth?.extras?.settings?.autonomy || 'mandat').toLowerCase();
    const canonicalMode = GATE_PURPOSE[rawAutonomy] ? rawAutonomy : 'mandat';
    const gateInfo = GATE_PURPOSE[canonicalMode];

    const approvals = Array.isArray(truth?.approvals) ? truth.approvals : [];
    const pendingCount = approvals.filter(a => a && a.state === 'PENDING').length;
    const rawHist = Array.isArray(truth?.approvalHistory) ? truth.approvalHistory : [];

    // Chronological order (oldest -> newest) to detect consecutive fast approvals accurately
    const chrono = [...rawHist].map(h => {
      const at = parseTs(h.at);
      const answeredAt = parseTs(h.answeredAt);
      const decisionMs = (at != null && answeredAt != null && answeredAt >= at) ? (answeredAt - at) : null;
      const isManualApproval = (h.decision === 'once' || h.decision === 'session') && h.mode !== 'nonaktif';
      const fastApproval = isManualApproval && decisionMs != null && decisionMs < RUBBER_STAMP_THRESHOLD_MS;
      return {
        permissionId: h.permissionId || null,
        turnId: h.turnId || null,
        mode: h.mode || null,
        tool: h.tool || 'Tindakan',
        detail: h.detail || null,
        file: h.file || null,
        decision: h.decision || null,
        at,
        answeredAt,
        decisionMs,
        fastApproval,
        rubberStampFlag: false,
      };
    }).sort((a, b) => (a.at || 0) - (b.at || 0));

    let streak = 0;
    let maxStreak = 0;
    for (const row of chrono) {
      if (row.fastApproval) {
        streak += 1;
        if (streak > maxStreak) maxStreak = streak;
        if (streak >= 2) row.rubberStampFlag = true;
      } else if (row.decision != null) {
        streak = 0;
      }
    }
    const currentStreak = streak;
    const history = [...chrono].reverse(); // newest first for display

    const decided = chrono.filter(r => r.decision != null);
    const approvedCount = decided.filter(r => r.decision === 'once' || r.decision === 'session').length;
    const deniedCount = decided.filter(r => r.decision === 'deny').length;
    const fastApprovalCount = decided.filter(r => r.fastApproval).length;
    const latencies = decided.map(r => r.decisionMs).filter(v => v != null).sort((a, b) => a - b);
    const medianDecisionMs = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;

    const perm = truth?.permission || null;
    let activeItem = null;
    if (perm && pendingCount > 0) {
      const matchHist = chrono.find(r => r.permissionId && r.permissionId === perm.permissionId);
      const requestedAt = matchHist?.at || null;
      activeItem = {
        permissionId: perm.permissionId,
        tool: perm.tool || 'Tindakan',
        file: perm.file || null,
        detail: perm.detail || null,
        added: Number.isSafeInteger(perm.added) ? perm.added : null,
        removed: Number.isSafeInteger(perm.removed) ? perm.removed : null,
        allowable: perm.allowable !== false,
        requestedAt,
        waitMs: requestedAt != null ? Math.max(0, now - requestedAt) : null,
      };
    }

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      gateMode: canonicalMode,
      gateInfo,
      pendingCount,
      activeItem,
      history,
      metrics: {
        totalDecided: decided.length,
        approvedCount,
        deniedCount,
        fastApprovalCount,
        currentRubberStampStreak: currentStreak,
        maxRubberStampStreak: maxStreak,
        rubberStampAlert: currentStreak >= 2 || maxStreak >= 2,
        medianDecisionMs,
        thresholdMs: RUBBER_STAMP_THRESHOLD_MS,
      },
    };
  }

  function cardSummaryAuthority(truth, now = Date.now()) {
    const a = mapAuthority(truth, now);
    if (!a.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (a.pendingCount > 0) {
      return { primary: `${a.pendingCount} menunggu`, trend: a.gateInfo.label, status: 'Perlu keputusan', tone: 'alert' };
    }
    if (a.metrics.rubberStampAlert) {
      return { primary: '0 menunggu', trend: `Cap karet ${a.metrics.maxRubberStampStreak}x`, status: 'Perlu telaah', tone: 'warn' };
    }
    return { primary: '0 menunggu', trend: `${a.metrics.totalDecided} putusan · ${a.gateInfo.label}`, status: 'Tenang', tone: 'ok' };
  }

  // =========================================================================
  // WAVE A — MODULE 3: MODELS (Provider Constellation + ModelSync Freshness + Parasuraman 4-Stage Vector)
  // =========================================================================
  const MODEL_SYNC_STALE_MS = 30 * 60 * 1000; // 2x 15m sync interval
  const PARASURAMAN_BY_AUTONOMY = {
    'read-only': {
      profile: 'Read-Only',
      stages: [
        { key: 'acquire', label: 'Acquire', level: 85, mode: 'Otomatis (baca)', desc: 'Mengumpulkan konteks & baca berkas tanpa mutasi.' },
        { key: 'analyse', label: 'Analyse', level: 85, mode: 'Otomatis', desc: 'Menyintesis temuan & rekomendasi.' },
        { key: 'decide', label: 'Decide', level: 25, mode: 'Rekomendasi saja', desc: 'Hanya mengusulkan; tidak memilih eksekusi.' },
        { key: 'act', label: 'Act', level: 0, mode: 'Diblokir (0%)', desc: 'Seluruh aksi berkonsekuensi ditolak otomatis.' },
      ],
    },
    tanya: {
      profile: 'Tanya Semua',
      stages: [
        { key: 'acquire', label: 'Acquire', level: 85, mode: 'Otomatis', desc: 'Membaca berkas & status sistem secara langsung.' },
        { key: 'analyse', label: 'Analyse', level: 85, mode: 'Otomatis', desc: 'Menyusun rencana & bukti perubahan.' },
        { key: 'decide', label: 'Decide', level: 45, mode: 'Usul + Persetujuan', desc: 'Menunggu persetujuan pemilik di setiap aksi berkonsekuensi.' },
        { key: 'act', label: 'Act', level: 30, mode: 'Setelah Disetujui', desc: 'Eksekusi hanya berjalan pasca keputusan eksplisit.' },
      ],
    },
    mandat: {
      profile: 'Mandat',
      stages: [
        { key: 'acquire', label: 'Acquire', level: 90, mode: 'Otomatis', desc: 'Membaca konteks ruang kerja & memori.' },
        { key: 'analyse', label: 'Analyse', level: 90, mode: 'Otomatis', desc: 'Menganalisis tugas & merencanakan langkah.' },
        { key: 'decide', label: 'Decide', level: 65, mode: 'Mandat / Gate Risiko', desc: 'Langkah biasa jalan atas mandat; risiko tinggi (kredensial/hapus) ditahan.' },
        { key: 'act', label: 'Act', level: 65, mode: 'Terbatas Mandat', desc: 'Eksekusi langkah biasa otomatis; risiko tinggi wajib izin.' },
      ],
    },
    nonaktif: {
      profile: 'Gate Nonaktif',
      stages: [
        { key: 'acquire', label: 'Acquire', level: 95, mode: 'Otomatis', desc: 'Akuisisi penuh dalam batas sandbox.' },
        { key: 'analyse', label: 'Analyse', level: 95, mode: 'Otomatis', desc: 'Analisis penuh tanpa jeda.' },
        { key: 'decide', label: 'Decide', level: 90, mode: 'Otomatis (Dicatat)', desc: 'Prompt dilewati otomatis; tetap diaudit.' },
        { key: 'act', label: 'Act', level: 85, mode: 'Otomatis (Sandbox)', desc: 'Eksekusi langsung; protected-path & sandbox tetap aktif.' },
      ],
    },
  };

  function mapModels(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const asOf = parseTs(truth?.presence?.asOf);
    const pv = truth?.providers || null;
    const rawProviders = Array.isArray(pv?.providers) ? pv.providers : [];
    const activeId = pv?.active || null;
    const activeModel = pv?.model || null;

    const providers = rawProviders.map(p => {
      const cs = p.catalogSync || null;
      const syncedAt = parseTs(cs?.syncedAt);
      const snapAgeMs = syncedAt != null ? Math.max(0, now - syncedAt) : (typeof cs?.snapshotAgeMs === 'number' ? cs.snapshotAgeMs : null);
      const stale = cs?.stale === true || (snapAgeMs != null && snapAgeMs > MODEL_SYNC_STALE_MS);
      const namedModels = [...new Set([
        ...(p.model ? [p.model] : []),
        ...(Array.isArray(p.authorizedModels) ? p.authorizedModels.filter(m => m && m !== '*') : []),
        ...(Array.isArray(p.extraModels) ? p.extraModels : []),
        ...(Array.isArray(p.aliases) ? p.aliases : []),
      ])];
      const upstreamCount = Number.isSafeInteger(cs?.upstreamCount) ? cs.upstreamCount : 0;
      const totalModels = Math.max(namedModels.length, upstreamCount);
      return {
        id: p.id,
        label: p.label || p.id,
        kind: p.kind || 'live',
        isActive: p.id === activeId,
        model: p.model || null,
        executable: p.executable === true,
        grantStatus: p.grantStatus || 'none',
        namedModels,
        upstreamCount,
        totalModels,
        keyCount: Number.isSafeInteger(p.keyCount) ? p.keyCount : 0,
        healthyKeys: Number.isSafeInteger(p.healthyKeys) ? p.healthyKeys : 0,
        sync: {
          syncedAt,
          snapshotAgeMs: snapAgeMs,
          stale,
          neverSynced: syncedAt == null && p.kind === 'live',
          lastError: cs?.lastError || null,
        },
      };
    });

    const staleCount = providers.filter(p => p.sync.stale || p.sync.neverSynced).length;
    const totalCatalogModels = providers.reduce((s, p) => s + p.totalModels, 0);
    const rawAutonomy = String(truth?.extras?.settings?.autonomy || 'mandat').toLowerCase();
    const autonomyKey = PARASURAMAN_BY_AUTONOMY[rawAutonomy] ? rawAutonomy : 'mandat';
    const autonomyVector = PARASURAMAN_BY_AUTONOMY[autonomyKey];

    // Real Core activity pulse for Models graph (never fabricated):
    // Lights up ONLY while Core has an active turn, an active Pandawa run,
    // or a recent unfinalized/active model turn in activityEvents.
    const turnAct = computeTurnActivity(truth, now);
    const pulsingProviderSet = new Set();
    const pulsingModelSet = new Set();
    const normalizeModel = s => String(s || '').trim().toLowerCase();
    const matchModelName = (candidate, target) => {
      const a = normalizeModel(candidate), b = normalizeModel(target);
      if (!a || !b) return false;
      return a === b || a.split('/').pop() === b.split('/').pop();
    };

    const activeRuns = Array.isArray(truth?.missionsLive?.active) ? truth.missionsLive.active : [];
    let hasLiveRun = false;
    for (const r of activeRuns) {
      if (!r || (r.phase && r.phase !== 'RUNNING' && r.phase !== 'ACCEPTED')) continue;
      hasLiveRun = true;
      if (r.model) {
        pulsingModelSet.add(r.model);
        for (const p of providers) {
          if (matchModelName(p.model, r.model) || p.namedModels.some(nm => matchModelName(nm, r.model))) {
            pulsingProviderSet.add(p.id);
          }
        }
      }
    }

    let hasActiveTurnEvent = false;
    for (const ev of turnAct.events) {
      if (!ev || !turnAct.isEventActive(ev)) continue;
      if (['turn_start', 'read', 'edit', 'run', 'shell', 'discussion'].includes(ev.kind)) {
        hasActiveTurnEvent = true;
        if (ev.provider) pulsingProviderSet.add(ev.provider);
        if (ev.model) pulsingModelSet.add(ev.model);
      }
    }

    const coreBusy = turnAct.activeTurns > 0 || turnAct.activePandawaRuns > 0 || turnAct.openTurns.size > 0 || hasLiveRun || hasActiveTurnEvent;
    if (coreBusy && activeId && pulsingProviderSet.size === 0) {
      pulsingProviderSet.add(activeId);
    }
    if (coreBusy && activeModel && pulsingModelSet.size === 0) {
      pulsingModelSet.add(activeModel);
    }

    const providersWithPulse = providers.map(p => {
      const pModels = p.namedModels.filter(nm => [...pulsingModelSet].some(pm => matchModelName(nm, pm)));
      const pulsing = pulsingProviderSet.has(p.id) || pModels.length > 0;
      return { ...p, pulsing, pulsingModels: pModels };
    });

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      activeProvider: activeId,
      activeModel,
      executable: pv?.executable === true,
      liveInference: pv?.liveInference === true,
      activeModelMissing: pv?.activeModelMissing || null,
      combos: Array.isArray(pv?.combos) ? pv.combos : [],
      providers: providersWithPulse,
      totalCatalogModels,
      staleCount,
      autonomyKey,
      autonomyVector,
      usage: truth?.extras?.usage || null,
      activity: {
        pulsing: coreBusy && (pulsingProviderSet.size > 0 || pulsingModelSet.size > 0),
        activeTurns: turnAct.activeTurns,
        activePandawaRuns: turnAct.activePandawaRuns,
        pulsingProviders: [...pulsingProviderSet],
        pulsingModels: [...pulsingModelSet],
      },
      empty: providers.length === 0,
    };
  }

  function cardSummaryModels(truth, now = Date.now()) {
    const m = mapModels(truth, now);
    if (!m.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (m.empty) return { primary: '0 provider', trend: 'Belum terhubung', status: 'Kosong', tone: 'muted' };
    const modelShort = m.activeModel ? m.activeModel.split('/').pop().slice(0, 18) : 'Belum dipilih';
    const trend = m.staleCount > 0 ? `${m.staleCount} sync stale` : `${m.providers.length} prov · ${m.totalCatalogModels} mdl`;
    const tone = !m.executable ? 'warn' : (m.staleCount > 0 ? 'warn' : 'ok');
    return { primary: modelShort, trend, status: m.executable ? 'Siap' : 'Perlu grant', tone };
  }

  // =========================================================================
  // SHARED REACT STREAM MAPPER (Yao et al. 2023 — Capabilities, Missions, Diagnostics)
  // =========================================================================
  function mapReActStream(activityEvents) {
    const events = Array.isArray(activityEvents) ? activityEvents : [];
    return events.slice(-60).map(ev => {
      const kind = String(ev?.kind || '');
      let phase = 'Observation';
      let summary = '';
      if (kind === 'turn_start') {
        phase = 'Thought';
        summary = 'Giliran agen dimulai (perencanaan di Core)';
      } else if (kind === 'read' || kind === 'edit' || kind === 'run' || kind === 'shell') {
        phase = 'Action';
        const target = ev.tool || kind;
        const filePart = ev.file ? ` · ${ev.file}` : '';
        const diffPart = (ev.added != null || ev.removed != null) ? ` (+${ev.added ?? 0}/-${ev.removed ?? 0})` : '';
        summary = `${target}${filePart}${diffPart}`;
      } else if (kind === 'permission') {
        phase = 'Action';
        summary = `Menunggu izin: ${ev.tool || 'tindakan'}${ev.file ? ' · ' + ev.file : ''}`;
      } else if (kind === 'permission_answer') {
        phase = 'Observation';
        summary = `Keputusan izin: ${ev.decision || ev.status || 'terjawab'}`;
      } else if (kind === 'final') {
        phase = 'Observation';
        summary = ev.status === 'COMPLETED' ? 'Giliran selesai (COMPLETED)' : `Giliran berakhir: ${ev.status || 'UNKNOWN'}`;
      } else if (kind === 'discussion') {
        phase = 'Thought';
        summary = `Diskusi Pandawa ronde ${ev.round ?? '?'}/${ev.of ?? '?'} (${ev.state || 'RUNNING'})`;
      } else if (kind === 'memory_recall') {
        phase = 'Thought';
        const cnt = Array.isArray(ev.memoryIds) ? ev.memoryIds.length : 0;
        summary = `Memanggil ${cnt} memori persisten`;
      } else if (kind === 'memory_write') {
        phase = 'Observation';
        const cnt = Array.isArray(ev.memoryIds) ? ev.memoryIds.length : 0;
        summary = `Menyimpan ${cnt} memori persisten`;
      } else {
        phase = 'Observation';
        summary = ev.label || ev.status || kind || 'Peristiwa';
      }
      return {
        seq: ev?.seq ?? null,
        turnId: ev?.turnId || null,
        kind,
        phase,
        tool: ev?.tool || null,
        file: ev?.file || null,
        status: ev?.status || null,
        at: parseTs(ev?.at),
        summary,
      };
    }).reverse(); // newest first
  }

  // =========================================================================
  // WAVE A — MODULE 4: CAPABILITIES (MCP Control Graph + Live ReAct Stream)
  // =========================================================================
  function mapCapabilities(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const asOf = parseTs(truth?.presence?.asOf);
    const summary = truth?.extras?.capabilities || null;
    const kap = truth?.extras?.kapabilitas || null;
    const events = Array.isArray(truth?.activityEvents) ? truth.activityEvents : [];
    const reactStream = mapReActStream(events);
    const turnAct = computeTurnActivity(truth, now);

    // Count real tool invocations from activityEvents + track currently active/pulsing calls
    const callCounts = new Map();
    const lastCalledAt = new Map();
    const activeToolNames = new Set();
    const activeToolReason = new Map();
    const fileMap = new Map();
    for (const ev of events) {
      if (!ev || !['read', 'edit', 'run', 'shell', 'permission'].includes(ev.kind)) continue;
      const toolName = String(ev.tool || ev.kind || '').toLowerCase();
      if (!toolName) continue;
      callCounts.set(toolName, (callCounts.get(toolName) || 0) + 1);
      const t = parseTs(ev.at);
      if (t != null) lastCalledAt.set(toolName, Math.max(lastCalledAt.get(toolName) || 0, t));
      const inOpenTurn = Boolean(ev.turnId && turnAct.openTurns.has(ev.turnId));
      const inWindow = turnAct.isFresh(ev.at);
      if (inOpenTurn || inWindow) {
        activeToolNames.add(toolName);
        activeToolReason.set(toolName, inOpenTurn ? 'active_turn' : 'recent_call');
      }
      if (ev.file) {
        const fname = String(ev.file).trim();
        if (fname) {
          const prev = fileMap.get(fname);
          const pulsing = inOpenTurn || inWindow;
          fileMap.set(fname, {
            id: 'file:' + fname,
            name: fname,
            tool: toolName,
            kind: ev.kind,
            at: t ?? prev?.at ?? null,
            count: (prev?.count || 0) + 1,
            pulsing: Boolean(prev?.pulsing || pulsing),
          });
        }
      }
    }

    const matchCalls = (id, tools = []) => {
      const lowId = String(id || '').toLowerCase();
      let count = 0, lastAt = null, pulsing = false, pulseReason = null;
      for (const [tName, c] of callCounts.entries()) {
        const hit = tName === lowId || tName.startsWith(lowId + '__') || tName.includes(lowId)
          || tools.some(x => String(x).toLowerCase() === tName);
        if (hit) {
          count += c;
          const lt = lastCalledAt.get(tName);
          if (lt && (!lastAt || lt > lastAt)) lastAt = lt;
          if (activeToolNames.has(tName)) {
            pulsing = true;
            pulseReason = activeToolReason.get(tName) || 'recent_call';
          }
        }
      }
      return { count, lastAt, pulsing, pulseReason };
    };

    const nodes = [];
    for (const s of (kap?.mcpServers || [])) {
      const m = matchCalls(s.id, s.tools);
      nodes.push({
        id: 'mcp:' + s.id, name: s.id, group: 'mcp', control: 'Model may call',
        transport: s.transport || 'stdio', running: s.running === true,
        toolCount: s.tools.length, invokedCount: m.count, invoked: m.count > 0, lastCalledAt: m.lastAt,
        pulsing: m.pulsing, pulseReason: m.pulseReason,
        lastError: s.lastError || null,
      });
    }
    for (const ps of (kap?.productivity || [])) {
      if (nodes.some(n => n.name === ps.id)) continue;
      const m = matchCalls(ps.id, []);
      nodes.push({
        id: 'prod:' + ps.id, name: ps.name || ps.id, group: 'mcp', control: 'Model may call',
        transport: ps.transport || 'http', running: ps.connected === true,
        toolCount: 0, invokedCount: m.count, invoked: m.count > 0, lastCalledAt: m.lastAt,
        pulsing: m.pulsing, pulseReason: m.pulseReason,
        lastError: null,
      });
    }
    for (const p of (kap?.plugins || [])) {
      const m = matchCalls(p.id || p.name, []);
      nodes.push({
        id: 'plugin:' + (p.id || p.name), name: p.name || p.id, group: 'plugin', control: 'App supplies',
        transport: p.source || 'builtin', running: p.loaded === true,
        toolCount: p.toolCount || 0, invokedCount: m.count, invoked: m.count > 0, lastCalledAt: m.lastAt,
        pulsing: m.pulsing, pulseReason: m.pulseReason,
        lastError: null,
      });
    }
    for (const sk of (kap?.skills || [])) {
      const m = matchCalls(sk.name, []);
      nodes.push({
        id: 'skill:' + sk.name, name: sk.name, group: 'skill', control: 'User invokes',
        transport: 'local', running: sk.enabled !== false,
        toolCount: 0, invokedCount: m.count, invoked: m.count > 0, lastCalledAt: m.lastAt,
        pulsing: m.pulsing, pulseReason: m.pulseReason,
        lastError: null,
      });
    }

    // Attach each real active file to its matched capability node (or Damar core if builtin workspace tool)
    const activeFiles = [...fileMap.values()].slice(-12).map(f => {
      const ownerNode = nodes.find(n => {
        const low = String(n.name || '').toLowerCase();
        return f.tool === low || f.tool.startsWith(low + '__') || f.tool.includes(low);
      });
      return { ...f, parentId: ownerNode ? ownerNode.id : 'core:damar' };
    });

    const activeInvokedNodes = nodes.filter(n => n.invoked).length;
    const pulsingNodesCount = nodes.filter(n => n.pulsing).length + activeFiles.filter(f => f.pulsing).length;
    const totalCalls = [...callCounts.values()].reduce((a, b) => a + b, 0);

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      summary: {
        toolsExposed: summary?.toolsExposed ?? null,
        toolsTotal: summary?.toolsTotal ?? null,
        plugins: summary?.plugins ?? (kap?.plugins?.length || 0),
        mcpServers: summary?.mcpServers ?? (kap?.mcpServers?.length || 0),
        mcpConnected: summary?.mcpConnected ?? nodes.filter(n => n.group === 'mcp' && n.running).length,
        clientsRunning: summary?.clientsRunning ?? null,
      },
      nodes,
      activeFiles,
      activeInvokedNodes,
      pulsingNodesCount,
      isPulsing: pulsingNodesCount > 0,
      totalCalls,
      reactStream,
      empty: nodes.length === 0 && !summary,
    };
  }

  function cardSummaryCapabilities(truth, now = Date.now()) {
    const c = mapCapabilities(truth, now);
    if (!c.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (c.empty) return { primary: '0 kapabilitas', trend: 'Belum terbaca', status: 'Kosong', tone: 'muted' };
    const primary = c.summary.toolsExposed != null ? `${c.summary.toolsExposed} tool` : `${c.nodes.length} simpul`;
    const trend = c.totalCalls > 0 ? `${c.totalCalls} panggil sesi ini` : `${c.summary.mcpConnected} MCP aktif`;
    const tone = c.totalCalls > 0 ? 'ok' : (c.summary.mcpConnected > 0 ? 'info' : 'muted');
    return { primary, trend, status: c.totalCalls > 0 ? 'Menyala' : 'Siaga', tone };
  }

  // =========================================================================
  // WAVE A — MODULE 5: DEVICES (NIST Digital Twin Model/Shadow/Twin + Visual Sync Aging)
  // =========================================================================
  const DEVICE_FRESH_MS = 30 * 1000;
  const DEVICE_STALE_MS = 5 * 60 * 1000;

  function computeSyncState(lastSyncAt, now) {
    if (lastSyncAt == null) return { syncAgeMs: null, state: 'offline', freshness: 0, label: 'Belum pernah tersinkron' };
    const age = Math.max(0, now - lastSyncAt);
    const freshness = Math.max(0, Math.min(1, 1 - age / DEVICE_STALE_MS));
    if (age <= DEVICE_FRESH_MS) return { syncAgeMs: age, state: 'live', freshness, label: 'Segar' };
    if (age <= DEVICE_STALE_MS) return { syncAgeMs: age, state: 'aging', freshness, label: 'Menua' };
    return { syncAgeMs: age, state: 'stale', freshness: 0, label: 'Stale' };
  }

  function mapDevices(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const asOf = parseTs(truth?.presence?.asOf);
    const host = truth?.host?.host || null;
    const damar = truth?.host?.damar || null;
    const hostSampledAt = parseTs(truth?.host?.sampledAt) || asOf;
    const gw = truth?.extras?.devices?.gateway || null;
    const workers = Array.isArray(truth?.workers) ? truth.workers : [];

    const devices = [];

    // 1. Local Host PC — honest Digital Shadow (one-way OS telemetry)
    if (host) {
      const sync = computeSyncState(hostSampledAt, now);
      devices.push({
        id: 'host-local',
        name: host.hostname || 'PC Lokal',
        kind: 'host',
        nistClass: 'Shadow',
        nistReason: 'Telemetri OS baca-saja satu arah (CPU/RAM/Disk)',
        detail: `${host.osText || 'Host'} · ${host.cpuCores ?? '-'} inti · Uptime ${host.uptimeText || '-'}`,
        metrics: { cpuPct: host.cpuLoadPct ?? null, ramPct: host.ramUsedPct ?? null, diskPct: host.disk?.usedPct ?? null },
        lastSyncAt: hostSampledAt,
        sync,
      });
    }

    // 2. DAMAR Core & Gateway Bridge
    if (damar || gw) {
      const gwActive = Boolean(gw?.enabled && damar?.coreBound);
      const sync = computeSyncState(asOf, now);
      devices.push({
        id: 'damar-gateway',
        name: gwActive ? `Gateway DAMAR (:${gw.port ?? '-'})` : 'Node Core Lokal',
        kind: 'gateway',
        nistClass: gwActive ? 'Twin' : 'Shadow',
        nistReason: gwActive ? 'Jalur dua arah aktif melalui Gateway + Core' : 'Status lokal satu arah (Gateway nonaktif)',
        detail: `Core port ${damar?.corePort || '-'} · Daemon 3000: ${damar?.daemon3000 ? 'Aktif' : 'Tidak terjangkau'} · ${gw?.keys ?? 0} kunci`,
        metrics: null,
        lastSyncAt: asOf,
        sync,
      });
    }

    // 3. Connected MCP Worker Harnesses (real heartbeat lastSeenAt)
    for (const w of workers) {
      if (!w || w.kind !== 'mcp') continue;
      const t = parseTs(w.at);
      const sync = computeSyncState(t, now);
      devices.push({
        id: 'mcp-' + (w.sessionId || w.name),
        name: w.name || 'Worker MCP',
        kind: 'mcp-client',
        nistClass: 'Shadow',
        nistReason: 'Heartbeat sesi MCP satu arah dari daemon',
        detail: `Harness: ${w.harness || 'generic'} · Status: ${w.state || 'unknown'}`,
        metrics: null,
        lastSyncAt: t,
        sync,
      });
    }

    // 4. Gateway External Clients (real lastUsed timestamp)
    for (const c of (gw?.clients || [])) {
      const t = parseTs(c.lastUsed);
      const sync = computeSyncState(t, now);
      devices.push({
        id: 'gw-client-' + c.label,
        name: c.label,
        kind: 'gateway-client',
        nistClass: t ? 'Shadow' : 'Model',
        nistReason: t ? 'Tercatat dari permintaan terakhir ke Gateway' : 'Kunci terdaftar, belum ada heartbeat permintaan',
        detail: `${c.requests} permintaan tercatat`,
        metrics: null,
        lastSyncAt: t,
        sync,
      });
    }

    const liveCount = devices.filter(d => d.sync.state === 'live').length;
    const staleCount = devices.filter(d => d.sync.state === 'stale' || d.sync.state === 'offline').length;

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      devices,
      counts: {
        total: devices.length,
        live: liveCount,
        stale: staleCount,
        twins: devices.filter(d => d.nistClass === 'Twin').length,
        shadows: devices.filter(d => d.nistClass === 'Shadow').length,
        models: devices.filter(d => d.nistClass === 'Model').length,
      },
      companionConnected: false,
    };
  }

  function cardSummaryDevices(truth, now = Date.now()) {
    const d = mapDevices(truth, now);
    if (!d.connected && d.counts.total === 0) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    const primary = `${d.counts.total} perangkat`;
    const trend = `${d.counts.live} segar · ${d.counts.shadows} Shadow`;
    const tone = d.counts.live > 0 ? 'ok' : (d.counts.total > 0 ? 'warn' : 'muted');
    return { primary, trend, status: d.counts.live > 0 ? 'Tersinkron' : 'Stale', tone };
  }

  // =========================================================================
  // WAVE A — MODULE 6: DIAGNOSTICS (SRE Golden Signals + Data-Driven Core ECG)
  // =========================================================================
  const ECG_FLATLINE_MS = 12000;

  function mapDiagnostics(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const asOf = parseTs(truth?.presence?.asOf);
    const pr = truth?.presence || null;
    const act = pr?.activity || {};
    const host = truth?.host?.host || null;
    const damar = truth?.host?.damar || null;
    const pv = truth?.providers || null;
    const usage = truth?.extras?.usage || null;
    const cap = truth?.extras?.capabilities || null;
    const kap = truth?.extras?.kapabilitas || null;
    const ml = truth?.missionsLive || null;

    const rawBeats = Array.isArray(truth?.coreHeartbeat) ? truth.coreHeartbeat : [];
    const beats = rawBeats.slice(-48).map(b => ({
      t: parseTs(b.t),
      ok: b.ok === true,
      rttMs: typeof b.rttMs === 'number' && Number.isFinite(b.rttMs) ? b.rttMs : null,
      cpu: typeof b.cpu === 'number' ? b.cpu : null,
      ram: typeof b.ram === 'number' ? b.ram : null,
    })).filter(b => b.t != null);

    const lastOkBeat = [...beats].reverse().find(b => b.ok) || null;
    const lastBeatAt = lastOkBeat?.t || asOf;
    const beatAgeMs = lastBeatAt != null ? Math.max(0, now - lastBeatAt) : null;
    const ecgFlatline = !connected || lastBeatAt == null || beatAgeMs > ECG_FLATLINE_MS;

    // Component 1: Core & Host
    const lastRtt = lastOkBeat?.rttMs ?? null;
    const coreErrors = !connected ? 1 : (damar?.daemon3000 === false ? 1 : 0);
    const coreRow = {
      id: 'core',
      component: 'Core & Host',
      status: !connected ? 'crit' : (coreErrors > 0 ? 'warn' : 'ok'),
      statusLabel: !connected ? 'Terputus' : (pr?.lifecycle || 'READY'),
      latency: lastRtt != null ? `${lastRtt} ms (poll)` : '—',
      traffic: `${act.sessions ?? 0} sesi · ${act.activeTurns ?? 0} giliran`,
      errors: !connected ? 'Core tidak terjangkau' : (damar?.daemon3000 === false ? 'Daemon :3000 luring' : '0 galat'),
      saturation: host ? `CPU ${host.cpuLoadPct ?? '-'}% · RAM ${host.ramUsedPct ?? '-'}% · Disk ${host.disk?.usedPct ?? '-'}%` : 'Metrik host belum terbaca',
    };

    // Component 2: Model & Provider
    const provList = Array.isArray(pv?.providers) ? pv.providers : [];
    const provErrs = provList.filter(p => p.catalogSync?.lastError).length + (usage?.blocked ? 1 : 0);
    const tokPct = (usage?.totalTokens != null && usage?.limitTokens) ? Math.min(100, Math.round((usage.totalTokens / usage.limitTokens) * 100)) : null;
    const modelRow = {
      id: 'model',
      component: 'Model & Provider',
      status: !connected ? 'muted' : (provErrs > 0 || !pv?.executable ? 'warn' : 'ok'),
      statusLabel: pv?.executable ? 'Siap' : 'Belum siap',
      latency: 'p50/p99 belum tersedia',
      traffic: usage?.attempts != null ? `${usage.attempts} percobaan · ${Number(usage.totalTokens || 0).toLocaleString('id-ID')} tok` : 'Belum ada data pemakaian',
      errors: provErrs > 0 ? `${provErrs} galat/batas` : '0 galat',
      saturation: tokPct != null ? `${tokPct}% anggaran token` : 'Tanpa batas token',
    };

    // Component 3: MCP Servers
    const mcpServers = kap?.mcpServers || [];
    const mcpErrs = mcpServers.filter(s => s.lastError).length;
    const mcpConn = cap?.mcpConnected ?? mcpServers.filter(s => s.running).length;
    const mcpTot = cap?.mcpServers ?? mcpServers.length;
    const mcpRow = {
      id: 'mcp',
      component: 'Server MCP',
      status: !connected ? 'muted' : (mcpErrs > 0 ? 'warn' : (mcpTot > 0 ? 'ok' : 'muted')),
      statusLabel: mcpTot > 0 ? `${mcpConn}/${mcpTot} aktif` : 'Belum ada',
      latency: 'p50/p99 belum tersedia',
      traffic: cap?.clientsRunning != null ? `${cap.clientsRunning} klien berjalan` : `${mcpConn} tersambung`,
      errors: mcpErrs > 0 ? `${mcpErrs} server galat` : '0 galat',
      saturation: mcpTot > 0 ? `${Math.round((mcpConn / Math.max(1, mcpTot)) * 100)}% terhubung` : '0 server',
    };

    // Component 4: Agents & Pandawa
    const failedRuns = (ml?.recent || []).filter(r => r.state === 'FAILED' || r.state === 'OUTCOME_UNKNOWN').length;
    const agentRow = {
      id: 'agents',
      component: 'Agen & Pandawa',
      status: !connected ? 'muted' : (failedRuns > 0 ? 'warn' : 'ok'),
      statusLabel: (act.activeTurns || act.activePandawaRuns) ? 'Bekerja' : 'Siaga',
      latency: 'p50/p99 belum tersedia',
      traffic: `${act.activeTurns ?? 0} giliran · ${act.activePandawaRuns ?? 0} run Pandawa`,
      errors: failedRuns > 0 ? `${failedRuns} run gagal (30 mnt)` : '0 gagal baru',
      saturation: `${act.pendingPermissions ?? 0} izin menunggu`,
    };

    const goldenSignals = [coreRow, modelRow, mcpRow, agentRow];
    // Symptom-first sorting: crit -> warn -> ok -> muted
    const sevRank = { crit: 0, alert: 1, warn: 2, ok: 3, muted: 4 };
    goldenSignals.sort((a, b) => (sevRank[a.status] ?? 9) - (sevRank[b.status] ?? 9));

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      ecg: {
        flatline: ecgFlatline,
        beats,
        lastBeatAt,
        beatAgeMs,
        lastRttMs: lastRtt,
      },
      host,
      damar,
      goldenSignals,
      reactStream: mapReActStream(truth?.activityEvents || []),
    };
  }

  function cardSummaryDiagnostics(truth, now = Date.now()) {
    const d = mapDiagnostics(truth, now);
    if (!d.connected) return { primary: 'FLATLINE', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    const cpu = d.host?.cpuLoadPct != null ? `CPU ${d.host.cpuLoadPct}%` : (d.ecg.lastRttMs != null ? `${d.ecg.lastRttMs} ms` : 'READY');
    const warnCnt = d.goldenSignals.filter(g => g.status === 'warn' || g.status === 'crit').length;
    const trend = warnCnt > 0 ? `${warnCnt} gejala` : (d.host?.ramUsedPct != null ? `RAM ${d.host.ramUsedPct}%` : '4 sinyal sehat');
    return { primary: cpu, trend, status: warnCnt > 0 ? 'Perlu cek' : 'Sehat', tone: warnCnt > 0 ? 'warn' : 'ok' };
  }

  // =========================================================================
  // WAVE B — MODULE 7: VOICE (Real TTS/STT Waveform + CASA Voice Identity + Mode)
  // =========================================================================
  function mapVoice(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const asOf = parseTs(truth?.presence?.asOf);
    const cfg = truth?.extras?.settings?.voice || truth?.voiceConfig || null;
    const mode = cfg?.mode || 'local';
    const preset = cfg?.preset || 'supertonic-M2';
    const style = cfg?.style || 'normal';
    const pitch = typeof cfg?.pitchSemitones === 'number' ? cfg.pitchSemitones : 0;
    const providerId = cfg?.providerId || '';
    const providerVoice = cfg?.providerTtsVoice || '';
    const micOptIn = truth?.voiceEnabled === true;

    const rawEvents = Array.isArray(truth?.voiceEvents) ? truth.voiceEvents : [];
    const events = rawEvents.slice(-30).map(e => ({
      kind: e.kind === 'stt' ? 'stt' : 'tts',
      turnId: e.turnId ? String(e.turnId) : null,
      engine: String(e.engine || 'unknown'),
      preset: e.preset ? String(e.preset) : null,
      synthesisSource: e.synthesisSource ? String(e.synthesisSource) : null,
      mode: e.mode ? String(e.mode) : mode,
      speechHeld: e.speechHeld === true,
      recovered: e.recovered === true,
      recoveryAttempted: e.recoveryAttempted === true,
      fallbackUsed: e.fallbackUsed === true,
      fallbackReason: e.fallbackReason ? String(e.fallbackReason) : null,
      errorReason: e.errorReason ? String(e.errorReason) : (e.fallbackReason ? String(e.fallbackReason) : null),
      peakAmp: typeof e.peakAmp === 'number' ? e.peakAmp : null,
      durationMs: typeof e.durationMs === 'number' ? e.durationMs : null,
      waveform: Array.isArray(e.waveform) ? e.waveform.slice(0, 96).map(Number).filter(Number.isFinite) : [],
      at: parseTs(e.at),
    }));

    const latestEvent = events.length ? events[events.length - 1] : null;
    const fallbackEvents = events.filter(e => e.fallbackUsed);
    const heldEvents = events.filter(e => e.speechHeld);
    const activeFallback = latestEvent?.fallbackUsed === true;
    const activeSpeechHeld = latestEvent?.speechHeld === true;
    const activeWaveform = latestEvent?.waveform?.length ? latestEvent.waveform : [];

    const expectedIdentity = mode === 'provider' && providerVoice
      ? `${providerId || 'provider'} / ${providerVoice}`
      : `${preset} (${style}${pitch ? `, ${pitch > 0 ? '+' : ''}${pitch} st` : ''})`;

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      config: { mode, preset, style, pitch, providerId, providerVoice, providerTtsModel: cfg?.providerTtsModel || '', providerSttModel: cfg?.providerSttModel || '' },
      micOptIn,
      expectedIdentity,
      activeFallback,
      activeSpeechHeld,
      fallbackCount: fallbackEvents.length,
      heldCount: heldEvents.length,
      latestEvent,
      activeWaveform,
      events: [...events].reverse(),
      ttsCount: events.filter(e => e.kind === 'tts').length,
      sttCount: events.filter(e => e.kind === 'stt').length,
    };
  }

  function cardSummaryVoice(truth, now = Date.now()) {
    const v = mapVoice(truth, now);
    if (!v.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    const primary = v.config.mode === 'provider' ? (v.config.providerVoice || 'provider') : v.config.preset.replace('supertonic-', '');
    if (v.activeSpeechHeld) return { primary, trend: v.latestEvent?.errorReason || 'Supertonic gagal', status: 'Ucapan ditahan', tone: 'alert' };
    if (v.activeFallback) return { primary, trend: 'Fallback aktif (CASA)', status: 'Suara berubah', tone: 'alert' };
    const totalEv = v.ttsCount + v.sttCount;
    const trend = totalEv > 0 ? `${v.ttsCount} TTS · ${v.sttCount} STT` : `Mode ${v.config.mode}`;
    return { primary, trend, status: v.micOptIn ? 'Mik aktif' : 'Siaga', tone: totalEv > 0 ? 'ok' : 'info' };
  }

  // =========================================================================
  // WAVE B — MODULE 8: PANDAWA COUNCIL / MISSIONS
  // (Autonomous Discussion Stream + Real Cases + Dossier + Brief/Project + Horvitz Ledger)
  // =========================================================================
  const COUNCIL_AGENT_META = Object.freeze({
    damar:     { id: 'damar',     name: 'Damar',     code: 'CORE', role: 'Ketua & Penentu Keputusan' },
    puntadewa: { id: 'puntadewa', name: 'Puntadewa', code: 'P01',  role: 'Strategi, sintesis & arbitrase' },
    werkudara: { id: 'werkudara', name: 'Werkudara', code: 'P02',  role: 'Keamanan, infrastruktur & resiliensi' },
    janaka:    { id: 'janaka',    name: 'Janaka',    code: 'P03',  role: 'Rekayasa & implementasi' },
    nakula:    { id: 'nakula',    name: 'Nakula',    code: 'P04',  role: 'Data, statistik & analitik spasial' },
    sadewa:    { id: 'sadewa',    name: 'Sadewa',    code: 'P05',  role: 'Riset, bukti & verifikasi' },
    user:      { id: 'user',      name: 'Commander', code: 'OWN',  role: 'Owner' },
  });

  function resolveCouncilAgent(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return 'damar';
    if (s.includes('puntadewa') || s.includes('yudistira') || s.includes('yudhistira') || s === 'p01') return 'puntadewa';
    if (s.includes('werkudara') || s.includes('bima') || s === 'p02') return 'werkudara';
    if (s.includes('janaka') || s.includes('arjuna') || s === 'p03') return 'janaka';
    if (s.includes('nakula') || s === 'p04') return 'nakula';
    if (s.includes('sadewa') || s === 'p05') return 'sadewa';
    if (s === 'user' || s === 'owner' || s === 'commander' || s === 'pemilik') return 'user';
    return 'damar';
  }

  function mapMissions(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const ml = truth?.missionsLive || null;
    const asOf = parseTs(ml?.asOf) || parseTs(truth?.presence?.asOf);
    const active = Array.isArray(ml?.active) ? ml.active : [];
    const recent = Array.isArray(ml?.recent) ? ml.recent : [];
    const discussions = Array.isArray(ml?.discussions) ? ml.discussions : [];
    const alerts = Array.isArray(ml?.alerts) ? ml.alerts : [];
    const rawActivity = Array.isArray(truth?.activityEvents) ? truth.activityEvents : [];
    const reactStream = mapReActStream(rawActivity);

    // Horvitz Initiative Ledger: autonomous actions, deferrals, and deliberate non-actions from real sources
    const ledger = [];
    for (const p of (truth?.cyber?.patroli || [])) {
      const clean = p.state === 'COMPLETED' && !p.error;
      ledger.push({
        kind: clean ? 'non-action' : 'autonomous',
        label: clean ? 'Non-tindakan (Patroli Bersih)' : 'Tindakan Otonom (Patroli)',
        actor: 'Werkudara (' + (p.kind || 'patroli') + ')',
        reason: clean ? 'Patroli selesai tanpa insiden kritis — sengaja tidak melakukan intervensi.' : (p.error || p.outputPreview || p.task || 'Patroli dijalankan'),
        source: 'Patroli Core',
        at: parseTs(p.updatedAt || p.createdAt),
      });
    }
    for (const a of alerts) {
      ledger.push({
        kind: 'autonomous',
        label: 'Peringatan Proaktif',
        actor: 'Mata Dewa',
        reason: a.message || a.location || 'Peringatan dikirim ke pemilik',
        source: 'Mata Dewa Proaktif',
        at: parseTs(a.at),
      });
    }
    for (const b of (truth?.otomasi?.briefs || [])) {
      ledger.push({
        kind: b.outcome === 'COMPLETED' ? 'autonomous' : 'non-action',
        label: b.outcome === 'COMPLETED' ? 'Brief Otonom Terkirim' : 'Brief Tidak Terkirim',
        actor: 'Penjadwal Otomasi',
        reason: `${b.outcome || 'UNKNOWN'} · ${b.recipients ?? 0} penerima`,
        source: 'Daemon Otomasi',
        at: parseTs(b.at),
      });
    }
    for (const h of (truth?.approvalHistory || [])) {
      if (h.decision === 'deny') {
        ledger.push({
          kind: 'non-action',
          label: 'Non-tindakan (Ditolak Pemilik)',
          actor: h.tool || 'Agen',
          reason: `Ditahan oleh Gerbang Otoritas: ${h.file || h.detail || 'tanpa detail'}`,
          source: 'Authority Gate',
          at: parseTs(h.answeredAt || h.at),
        });
      }
    }
    ledger.sort((a, b) => (b.at || 0) - (a.at || 0));

    // ---- Pandawa Council Real Data Mapping (zero demo/fabricated data) ----
    const stream = [];
    const literature = [];
    const hypotheses = [];
    const pushUnique = (arr, v) => {
      const s = typeof v === 'string' ? v.trim() : '';
      if (s && !arr.includes(s)) arr.push(s);
    };

    // 1. Real Pandawa discussions from presenceTruth.missionsLive.discussions
    discussions.forEach((d, idx) => {
      if (!d || typeof d !== 'object') return;
      if (Array.isArray(d.literature)) d.literature.forEach(x => pushUnique(literature, x));
      if (Array.isArray(d.hypotheses)) d.hypotheses.forEach(x => pushUnique(hypotheses, x));
      if (Array.isArray(d.messages) && d.messages.length > 0) {
        d.messages.forEach((msg, mIdx) => {
          const sp = resolveCouncilAgent(msg.speaker || msg.agent || msg.worker);
          const rawIntr = msg.interruptedBy || msg.cutInFrom || (msg.turnKind === 'interjection' ? (msg.targetMember || 'damar') : null);
          const intr = rawIntr ? resolveCouncilAgent(rawIntr) : null;
          if (msg.literature) pushUnique(literature, msg.literature);
          if (msg.hypothesis) pushUnique(hypotheses, msg.hypothesis);
          stream.push({
            id: `disc-${d.id || idx}-m-${mIdx}`,
            speaker: sp,
            speakerName: COUNCIL_AGENT_META[sp]?.name || msg.speakerName || 'Damar',
            speakerRole: COUNCIL_AGENT_META[sp]?.role || msg.speakerRole || 'Ketua & Penentu Keputusan',
            turnKind: msg.turnKind || (intr ? 'interjection' : 'message'),
            tag: String(msg.tag || (intr ? 'SELAAN OTONOM' : 'DISKUSI PANDAWA')).toUpperCase(),
            evidence: msg.evidence || (d.topic ? `Topik: ${d.topic}` : null),
            text: String(msg.text || msg.content || ''),
            interruptedBy: intr,
            shot: msg.shot || (intr || msg.turnKind === 'interjection' ? 'CLASH' : 'FOCUS'),
            cycle: Number.isSafeInteger(msg.round) ? msg.round : (Number.isSafeInteger(d.round) ? d.round : mIdx + 1),
            at: parseTs(msg.at || d.updatedAt) || asOf,
            source: 'Diskusi Pandawa',
          });
        });
      } else {
        const sp = resolveCouncilAgent(d.speaker || d.worker || 'damar');
        const intr = d.interruptedBy ? resolveCouncilAgent(d.interruptedBy) : null;
        const roundStr = d.round != null ? `ronde ${d.round}${d.of != null ? ' dari ' + d.of : ''}` : 'berjalan';
        stream.push({
          id: `disc-${d.id || idx}`,
          speaker: sp,
          speakerName: COUNCIL_AGENT_META[sp]?.name || 'Damar',
          speakerRole: COUNCIL_AGENT_META[sp]?.role || 'Ketua & Penentu Keputusan',
          turnKind: intr ? 'interjection' : 'status',
          tag: intr ? 'SELAAN OTONOM' : (d.state === 'RUNNING' ? 'DISKUSI PANDAWA AKTIF' : `DISKUSI · ${String(d.state || 'STATUS').toUpperCase()}`),
          evidence: d.topic ? `Topik: ${d.topic}` : `ID ${d.id || '-'} · ${roundStr}`,
          text: d.text || d.summary || `Diskusi Pandawa ${d.id || ''} sedang ${roundStr} (${d.state || 'RUNNING'}).`,
          interruptedBy: intr,
          shot: intr ? 'CLASH' : 'WIDE',
          cycle: Number.isSafeInteger(d.round) ? d.round : 1,
          at: parseTs(d.updatedAt || d.at) || asOf,
          source: 'Diskusi Pandawa',
        });
      }
    });

    // 2. Real active Pandawa runs (concurrent distinct agents trigger honest CLASH two-shot)
    let prevActiveAgent = null;
    active.forEach((r, idx) => {
      const sp = resolveCouncilAgent(r.worker || r.name);
      const isConcurrentClash = Boolean(prevActiveAgent && prevActiveAgent !== sp);
      stream.push({
        id: `run-active-${r.id || idx}`,
        speaker: sp,
        speakerName: COUNCIL_AGENT_META[sp]?.name || (r.name || 'Pandawa'),
        tag: isConcurrentClash ? 'SELAAN INSTING · PARALEL' : (r.phase === 'RUNNING' ? 'EKSEKUSI PANDAWA' : 'ANTREAN PANDAWA'),
        evidence: r.model ? `Model: ${r.model}` : `Run ${r.id || '-'}`,
        text: `${r.name || COUNCIL_AGENT_META[sp]?.name || 'Pandawa'} sedang ${r.phase === 'RUNNING' ? 'bekerja aktif di Core' : 'menunggu antrean eksekusi'}${r.model ? ' menggunakan ' + r.model : ''}.`,
        interruptedBy: isConcurrentClash ? prevActiveAgent : null,
        shot: isConcurrentClash ? 'CLASH' : 'FOCUS',
        cycle: idx + 1,
        at: parseTs(r.createdAt) || asOf,
        source: 'Run Pandawa',
      });
      prevActiveAgent = sp;
    });

    // 3. Real activity feed events (window.__activityLog)
    rawActivity.slice(-40).forEach((ev, idx) => {
      if (!ev || typeof ev !== 'object') return;
      const kind = String(ev.kind || '');
      const sp = resolveCouncilAgent(ev.speaker || ev.agent || ev.worker || (kind === 'permission_answer' ? 'user' : 'damar'));
      let tag = 'AKTIVITAS CORE';
      let text = '';
      let evidence = null;
      if (kind === 'discussion') {
        tag = 'DISKUSI PANDAWA';
        evidence = ev.discussionId ? `ID ${ev.discussionId} · Ronde ${ev.round ?? '?'}/${ev.of ?? '?'}` : null;
        text = ev.text || `Progres diskusi Pandawa: ronde ${ev.round ?? '?'} dari ${ev.of ?? '?'} (${ev.state || 'RUNNING'}).`;
      } else if (kind === 'turn_start') {
        tag = 'INISIASI GILIRAN';
        text = 'Giliran penalaran agen dimulai di Core.';
      } else if (kind === 'read' || kind === 'edit' || kind === 'run' || kind === 'shell') {
        tag = kind === 'read' ? 'KAJIAN BERKAS' : (kind === 'edit' ? 'MUTASI BERKAS' : 'EKSEKUSI TOOL');
        const target = ev.tool || kind;
        const filePart = ev.file ? ` · ${ev.file}` : '';
        const diffPart = (ev.added != null || ev.removed != null) ? ` (+${ev.added ?? 0}/-${ev.removed ?? 0})` : '';
        evidence = `${target}${filePart}`;
        text = `Menjalankan ${target}${filePart}${diffPart}.`;
      } else if (kind === 'permission') {
        tag = 'GERBANG OTORITAS';
        evidence = ev.tool ? `Tool: ${ev.tool}` : null;
        text = `Menunggu keputusan pemilik untuk ${ev.tool || 'tindakan'}${ev.file ? ' pada ' + ev.file : ''}.`;
      } else if (kind === 'permission_answer') {
        tag = 'KEPUTUSAN OWNER';
        text = `Owner memberikan keputusan izin: ${ev.decision || ev.status || 'terjawab'}.`;
      } else if (kind === 'alert') {
        tag = 'SINYAL MATA DEWA';
        evidence = ev.source ? `Sumber: ${ev.source}` : null;
        text = ev.label || 'Peringatan masuk dari Mata Dewa.';
      } else if (kind === 'final') {
        tag = 'GILIRAN SELESAI';
        text = ev.status === 'COMPLETED' ? 'Giliran agen selesai dengan status COMPLETED.' : `Giliran berakhir dengan status ${ev.status || 'UNKNOWN'}.`;
      } else {
        text = ev.label || ev.status || kind || 'Peristiwa Core tercatat.';
      }
      stream.push({
        id: `act-${ev.seq ?? idx}-${kind}`,
        speaker: sp,
        speakerName: COUNCIL_AGENT_META[sp]?.name || 'Damar',
        tag,
        evidence,
        text,
        interruptedBy: null,
        shot: kind === 'discussion' ? 'WIDE' : 'FOCUS',
        cycle: Number.isSafeInteger(ev.round) ? ev.round : (idx + 1),
        at: parseTs(ev.at),
        source: 'Activity Core',
      });
    });

    stream.sort((a, b) => (a.at || 0) - (b.at || 0));
    const trimmedStream = stream.slice(-80);

    // 4. Real detected cases (Core Council Radar + Cybersec patrol/alerts + Mata Dewa alerts + Discussions + Active runs + Approval history)
    const cases = [];
    const seenCaseIds = new Set();
    const pushCase = (c) => {
      if (!c || !c.id || seenCaseIds.has(c.id)) return;
      seenCaseIds.add(c.id);
      cases.push(c);
    };
    for (const rc of (Array.isArray(ml?.cases) ? ml.cases : [])) {
      if (!rc || typeof rc !== 'object') continue;
      pushCase({
        id: rc.id || `core-case-${cases.length}`,
        title: rc.title || 'Case Otonom Core',
        domain: rc.domain || 'Core Radar',
        trigger: rc.trigger || rc.title || 'Sinyal otonom terdeteksi di Core.',
        status: rc.discussed ? 'DIDISKUSIKAN' : (rc.severity ? String(rc.severity).toUpperCase() : 'AKTIF'),
        source: rc.source || 'Core Radar',
        speaker: resolveCouncilAgent(rc.actor || 'damar'),
        at: parseTs(rc.at) || asOf,
        coreCase: true,
        discussed: rc.discussed === true,
      });
    }
    for (const ca of (truth?.cyber?.alerts || [])) {
      pushCase({
        id: `cyber-alert-${ca.id || cases.length}`,
        title: ca.title || ca.summary || 'Insiden Keamanan Cybersec',
        domain: 'Cyber Defense',
        trigger: ca.summary || ca.detail || ca.title || 'Sinyal insiden aktif dari Damar Cyber.',
        status: ca.severity ? String(ca.severity).toUpperCase() : 'AKTIF',
        source: 'Damar Cyber',
        speaker: 'werkudara',
        at: parseTs(ca.at || ca.updatedAt),
      });
    }
    for (const p of (truth?.cyber?.patroli || [])) {
      const hasFinding = Boolean(p.error || p.state === 'FAILED' || p.outputPreview);
      cases.push({
        id: `cyber-patrol-${p.runId || p.kind || cases.length}`,
        title: `Patroli Cybersec · ${p.kind || 'Sistem'}`,
        domain: 'Patroli Cybersec',
        trigger: p.error || p.outputPreview || (p.state === 'COMPLETED' ? 'Patroli selesai bersih tanpa insiden kritis.' : `Status patroli: ${p.state || 'RUNNING'}`),
        status: hasFinding ? 'TEMUAN' : (p.state || 'SELESAI'),
        source: 'Werkudara Patroli',
        speaker: 'werkudara',
        at: parseTs(p.updatedAt || p.createdAt),
      });
    }
    for (const a of alerts) {
      cases.push({
        id: `mdw-alert-${a.at || cases.length}`,
        title: a.location ? `Peringatan Mata Dewa · ${a.location}` : 'Peringatan Proaktif Mata Dewa',
        domain: 'Mata Dewa',
        trigger: a.message || a.location || 'Peringatan proaktif terdeteksi oleh Mata Dewa.',
        status: a.severity ? String(a.severity).toUpperCase() : 'PERINGATAN',
        source: 'Mata Dewa Proaktif',
        speaker: 'sadewa',
        at: parseTs(a.at),
      });
    }
    for (const d of discussions) {
      cases.push({
        id: `disc-case-${d.id || cases.length}`,
        title: d.topic || `Diskusi Pandawa · ${d.id || 'Aktif'}`,
        domain: 'Diskusi Pandawa',
        trigger: d.summary || `Diskusi aktif ronde ${d.round ?? '?'}/${d.of ?? '?'} (${d.state || 'RUNNING'}).`,
        status: d.state || 'RUNNING',
        source: 'Pandawa Council',
        speaker: resolveCouncilAgent(d.speaker || 'damar'),
        at: parseTs(d.updatedAt || d.at) || asOf,
      });
    }
    for (const r of active) {
      cases.push({
        id: `run-case-${r.id || cases.length}`,
        title: `${r.name || 'Pandawa'} · ${r.phase === 'RUNNING' ? 'Berjalan' : 'Antre'}`,
        domain: 'Misi Pandawa',
        trigger: `Run Pandawa ${r.id || '-'} (${r.model || 'model default'}) sedang ${r.phase === 'RUNNING' ? 'berjalan' : 'dalam antrean'}.`,
        status: r.phase || 'RUNNING',
        source: 'Core Run Registry',
        speaker: resolveCouncilAgent(r.worker || r.name),
        at: parseTs(r.createdAt) || asOf,
      });
    }
    for (const h of (truth?.approvalHistory || []).slice(-10)) {
      cases.push({
        id: `appr-case-${h.permissionId || cases.length}`,
        title: `Keputusan Otoritas · ${h.tool || 'Tindakan Agen'}`,
        domain: 'Authority Gate',
        trigger: `Keputusan: ${h.decision || 'terjawab'} — ${h.file || h.detail || 'tanpa detail tambahan'}.`,
        status: String(h.decision || 'TERJAWAB').toUpperCase(),
        source: 'Authority Gate',
        speaker: 'user',
        at: parseTs(h.answeredAt || h.at),
      });
    }
    cases.sort((a, b) => (b.at || 0) - (a.at || 0));

    // 5. Real topic/mission history (recent completed Pandawa runs + ledger entries)
    const history = [];
    for (const r of recent) {
      history.push({
        id: `recent-${r.id || history.length}`,
        title: r.name || 'Run Pandawa',
        domain: r.model || 'Pandawa Core',
        status: r.state === 'COMPLETED' ? 'SELESAI' : (r.state === 'FAILED' ? 'GAGAL' : String(r.state || 'SELESAI')),
        summary: r.error ? `Berakhir dengan galat: ${r.error}` : `Run ${r.id || '-'} selesai tercatat di registri Core.`,
        at: parseTs(r.updatedAt || r.createdAt),
        cycles: 1,
        litCount: 0,
        hypCount: 0,
        dispatchId: null,
        source: 'Registri Run Core',
      });
    }
    for (const l of ledger.slice(0, 12)) {
      history.push({
        id: `ledger-${l.source}-${l.at || history.length}`,
        title: `${l.label} · ${l.actor}`,
        domain: l.source,
        status: l.kind === 'non-action' ? 'NON-TINDAKAN' : 'OTONOM',
        summary: l.reason,
        at: l.at,
        cycles: 1,
        litCount: 0,
        hypCount: 0,
        dispatchId: null,
        source: l.source,
      });
    }
    history.sort((a, b) => (b.at || 0) - (a.at || 0));

    // 6. Real Brief & Project proposals from Core (only when Core actually supplies them)
    const rawBrief = ml?.briefProposal || ml?.proposals?.brief || null;
    const rawProject = ml?.projectProposal || ml?.proposals?.project || null;
    const brief = rawBrief && typeof rawBrief === 'object' ? {
      id: rawBrief.id || null,
      title: String(rawBrief.title || 'Brief Riset Pandawa'),
      trigger: String(rawBrief.trigger || ''),
      literature: Array.isArray(rawBrief.literature) ? rawBrief.literature : literature,
      hypotheses: Array.isArray(rawBrief.hypotheses) ? rawBrief.hypotheses : hypotheses,
      status: rawBrief.status || 'PENDING',
      at: parseTs(rawBrief.at) || asOf,
    } : null;
    const project = rawProject && typeof rawProject === 'object' ? {
      id: rawProject.id || rawProject.proposalId || null,
      discussionId: rawProject.discussionId || null,
      title: String(rawProject.title || 'Proposal Project Pandawa'),
      domain: String(rawProject.domain || 'Pandawa Council'),
      trigger: String(rawProject.trigger || ''),
      mission: String(rawProject.mission || ''),
      basis: String(rawProject.basis || ''),
      dissent: String(rawProject.dissent || ''),
      suggestedRoot: rawProject.suggestedRoot || null,
      packages: Array.isArray(rawProject.packages) ? rawProject.packages : [],
      dataRequirements: Array.isArray(rawProject.dataRequirements) ? rawProject.dataRequirements : [],
      literature: Array.isArray(rawProject.literature) ? rawProject.literature : literature,
      hypotheses: Array.isArray(rawProject.hypotheses) ? rawProject.hypotheses : hypotheses,
      status: rawProject.status || 'PENDING_OWNER',
      at: parseTs(rawProject.at) || asOf,
    } : null;
    const approvedProjects = Array.isArray(ml?.approvedProjects) ? ml.approvedProjects : (Array.isArray(truth?.extras?.councilProjects) ? truth.extras.councilProjects : []);

    if (brief) {
      brief.literature.forEach(x => pushUnique(literature, x));
      brief.hypotheses.forEach(x => pushUnique(hypotheses, x));
    }
    const packages = project ? project.packages : (Array.isArray(ml?.strategyPackages) ? ml.strategyPackages : []);

    let councilStage = 'idle';
    if (project) councilStage = 'handoff';
    else if (packages.length > 0) councilStage = 'strategy';
    else if (brief || (ml?.pendingApprovals || 0) > 0) councilStage = 'briefing';
    else if (discussions.length > 0 || active.length > 0 || trimmedStream.length > 0) councilStage = 'research';

    const council = {
      stage: councilStage,
      stream: trimmedStream,
      cases: cases.slice(0, 24),
      history: history.slice(0, 24),
      dossier: {
        trigger: cases[0]?.trigger || null,
        literature,
        hypotheses,
        packages,
      },
      brief,
      project,
      approvedProjects,
      empty: trimmedStream.length === 0 && cases.length === 0 && history.length === 0 && !brief && !project,
    };

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      counts: ml?.counts || { running: 0, queued: 0, activeTurns: 0, activeDiscussions: 0 },
      pendingApprovals: ml?.pendingApprovals || 0,
      active,
      recent,
      discussions,
      alerts,
      reactStream,
      ledger: ledger.slice(0, 24),
      nonActionCount: ledger.filter(x => x.kind === 'non-action').length,
      council,
      empty: active.length === 0 && recent.length === 0 && discussions.length === 0 && ledger.length === 0 && council.empty,
    };
  }

  function cardSummaryMissions(truth, now = Date.now()) {
    const m = mapMissions(truth, now);
    if (!m.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (m.active.length > 0) {
      return { primary: `${m.active.length} berjalan`, trend: `${m.counts.activeTurns} giliran · ${m.pendingApprovals} izin`, status: 'Aktif', tone: 'ok' };
    }
    return { primary: '0 aktif', trend: `${m.recent.length} baru selesai · ${m.ledger.length} inisiatif`, status: 'Tenang', tone: 'muted' };
  }

  // =========================================================================
  // WAVE B — MODULE 9: AUTOMATION (Real Schedules/Watches + Next Run + Non-Actions)
  // =========================================================================
  function computeNextDailyRun(hhmm, now) {
    if (typeof hhmm !== 'string' || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
    const [hh, mm] = hhmm.split(':').map(Number);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    const d = new Date(now);
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0);
    if (next.getTime() <= now) next.setDate(next.getDate() + 1);
    return next.getTime();
  }

  function mapAutomation(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const ot = truth?.otomasi || null;
    const asOf = parseTs(ot?.generatedAt) || parseTs(truth?.presence?.asOf);
    const available = ot?.available === true;
    const st = ot?.status || {};
    const briefs = Array.isArray(ot?.briefs) ? ot.briefs : [];

    const schedules = [];
    if (available) {
      const active = Boolean(st.enabled && st.running);
      const nextRunAt = active ? computeNextDailyRun(st.time, now) : null;
      schedules.push({
        id: 'daily-brief',
        name: 'Brief Harian WhatsApp',
        kind: 'schedule',
        active,
        enabled: st.enabled === true,
        schedulerRunning: st.running === true,
        cadence: st.time ? `Harian pukul ${st.time}` : 'Jadwal belum diatur',
        lastRunText: st.lastSent || (briefs[0]?.at ? new Date(briefs[0].at).toLocaleString('id-ID') : 'Belum pernah'),
        nextRunAt,
        nonActionReason: !st.enabled ? 'Dinonaktifkan oleh pemilik di Control' : (!st.running ? 'Penjadwal daemon tidak berjalan' : null),
      });
    }

    const cyb = truth?.cyber || null;
    if (cyb?.jadwalPatroli && (cyb.jadwalPatroli.sistemMenit || cyb.jadwalPatroli.jaringanMenit)) {
      const isAuto = cyb.modePatroli && cyb.modePatroli !== 'atas-permintaan';
      schedules.push({
        id: 'cyber-patrol',
        name: 'Patroli Keamanan Werkudara',
        kind: 'watch',
        active: Boolean(isAuto),
        enabled: Boolean(isAuto),
        schedulerRunning: Boolean(isAuto),
        cadence: `Sistem ${cyb.jadwalPatroli.sistemMenit ?? '-'} mnt · Jaringan ${cyb.jadwalPatroli.jaringanMenit ?? '-'} mnt`,
        lastRunText: cyb.werkudara?.lastRunAt ? new Date(cyb.werkudara.lastRunAt).toLocaleString('id-ID') : 'Belum ada patroli',
        nextRunAt: null,
        nonActionReason: isAuto ? null : 'Mode atas-permintaan (tidak berjalan otomatis)',
      });
    }

    const mdw = truth?.matadewa || null;
    if (mdw?.alerts) {
      schedules.push({
        id: 'matadewa-proactive',
        name: 'Pantauan Proaktif Mata Dewa',
        kind: 'watch',
        active: mdw.alerts.enabled === true,
        enabled: mdw.alerts.enabled === true,
        schedulerRunning: mdw.alerts.enabled === true,
        cadence: `${(mdw.watchPoints || []).length} titik pantau · ${(mdw.areas || []).length} area`,
        lastRunText: mdw.alerts.items?.[0]?.at || 'Belum ada peringatan',
        nextRunAt: null,
        nonActionReason: mdw.alerts.enabled ? null : 'Peringatan proaktif nonaktif',
      });
    }

    const ledger = [];
    for (const b of briefs) {
      const ok = b.outcome === 'COMPLETED';
      ledger.push({
        kind: ok ? 'action' : 'non-action',
        title: ok ? 'Brief Harian Terkirim' : `Brief Tidak Terkirim (${b.outcome || 'UNKNOWN'})`,
        detail: `${b.recipients ?? 0} penerima${b.chars != null ? ` · ${b.chars} karakter` : ''}`,
        at: parseTs(b.at),
      });
    }
    for (const s of schedules) {
      if (!s.active && s.nonActionReason) {
        ledger.push({
          kind: 'non-action',
          title: `Non-tindakan Disengaja: ${s.name}`,
          detail: s.nonActionReason,
          at: asOf,
        });
      }
    }
    ledger.sort((a, b) => (b.at || 0) - (a.at || 0));

    const activeSchedules = schedules.filter(s => s.active).length;

    return {
      connected,
      available,
      reason: ot?.reason || null,
      asOf,
      ageMs: ageMs(asOf, now),
      schedules,
      activeSchedules,
      briefs,
      ledger: ledger.slice(0, 20),
      nonActionCount: ledger.filter(x => x.kind === 'non-action').length,
      empty: schedules.length === 0 && briefs.length === 0,
    };
  }

  function cardSummaryAutomation(truth, now = Date.now()) {
    const a = mapAutomation(truth, now);
    if (!a.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (!a.available && a.schedules.length === 0) return { primary: 'Belum aktif', trend: 'Daemon belum terbaca', status: 'Luring', tone: 'muted' };
    const primary = `${a.activeSchedules} aktif`;
    const trend = `${a.schedules.length} jadwal · ${a.briefs.length} brief`;
    return { primary, trend, status: a.activeSchedules > 0 ? 'Berjalan' : 'Siaga', tone: a.activeSchedules > 0 ? 'ok' : 'muted' };
  }

  // =========================================================================
  // WAVE B — MODULE 10: FINANCE (Personal Informatics 5-Stage Honest State)
  // =========================================================================
  function mapFinance(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const asOf = parseTs(truth?.presence?.asOf);
    // Finance source is the Core-local ledger served by GET /api/r9/finance
    // (connected/terhubung true even when the ledger is still empty).
    const rawFin = truth?.extras?.finance || null;
    const hasSource = Boolean(rawFin && (rawFin.available === true || rawFin.connected === true || rawFin.terhubung === true));
    const entryCount = hasSource
      ? (Number.isSafeInteger(rawFin.entryCount) ? rawFin.entryCount : (Array.isArray(rawFin.entries) ? rawFin.entries.length : 0))
      : 0;

    const stages = [
      { step: 1, key: 'preparation', title: 'Preparation (Persiapan)', available: hasSource, status: hasSource ? 'Tersambung' : 'Belum terhubung', detail: hasSource ? 'Ledger lokal Core terhubung sebagai sumber keuangan owner.' : 'Menentukan akun keuangan, mata uang, dan persetujuan akses baca-saja di Core.' },
      { step: 2, key: 'collection', title: 'Collection (Pengumpulan)', available: hasSource, status: hasSource ? 'Tersinkron' : 'Belum terhubung', detail: hasSource ? `${entryCount} entri tercatat di ledger lokal Core. Rekening eksternal belum terhubung.` : 'Belum ada feed transaksi, rekening, atau portofolio yang tersambung ke DAMAR Core.' },
      { step: 3, key: 'integration', title: 'Integration (Integrasi)', available: false, status: 'Menunggu Collection', detail: 'Deduplikasi lintas sumber dan pengelompokan kategori otomatis memerlukan data Collection asli.' },
      { step: 4, key: 'reflection', title: 'Reflection (Refleksi)', available: false, status: 'Menunggu Integrasi', detail: 'Aliran kas & pergeseran kategori hanya digambar dari transaksi nyata, tanpa simulasi.' },
      { step: 5, key: 'action', title: 'Action (Tindakan)', available: false, status: 'Menunggu Refleksi', detail: 'Target anggaran dan misi keuangan aktif setelah sumber data asli terhubung.' },
    ];

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      hasSource,
      entryCount,
      totals: hasSource && rawFin.totals && typeof rawFin.totals === 'object' ? rawFin.totals : {},
      entries: hasSource && Array.isArray(rawFin.entries) ? rawFin.entries : [],
      source: hasSource ? (rawFin.source || 'core-local-ledger') : null,
      note: hasSource ? (rawFin.note || null) : null,
      stages,
    };
  }

  function cardSummaryFinance(truth, now = Date.now()) {
    const f = mapFinance(truth, now);
    if (!f.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (!f.hasSource) return { primary: 'Belum terhubung', trend: '0/5 tahap aktif', status: 'Tanpa sumber', tone: 'muted' };
    return { primary: 'Terhubung', trend: `${f.entryCount} entri ledger lokal`, status: 'Segar', tone: 'ok' };
  }

  // =========================================================================
  // WAVE B — MODULE 11: CODE (Real Workspace & Git Activity)
  // =========================================================================
  function mapCode(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const asOf = parseTs(truth?.presence?.asOf);
    const rawWs = Array.isArray(truth?.extras?.codeWorkspaces) ? truth.extras.codeWorkspaces
      : (Array.isArray(truth?.extras?.projects) ? truth.extras.projects.map(p => ({ ...p, isRepo: false, changedFiles: [], changedCount: 0, commits: [] })) : []);

    const workspaces = rawWs.map(w => ({
      cwd: String(w.cwd || ''),
      name: String(w.cwd || '').split(/[\\/]/).filter(Boolean).pop() || String(w.cwd || 'Workspace'),
      sessions: Number(w.sessions || 0),
      open: Number(w.open || 0),
      isRepo: w.isRepo === true,
      branch: w.branch || null,
      changedCount: Number.isSafeInteger(w.changedCount) ? w.changedCount : (Array.isArray(w.changedFiles) ? w.changedFiles.length : 0),
      changedFiles: Array.isArray(w.changedFiles) ? w.changedFiles : [],
      commits: Array.isArray(w.commits) ? w.commits : [],
      sampledAt: parseTs(w.sampledAt) || asOf,
    }));

    const fileEdits = (Array.isArray(truth?.activityEvents) ? truth.activityEvents : [])
      .filter(e => e && (e.kind === 'edit' || e.kind === 'read') && e.file)
      .slice(-20)
      .map(e => ({ kind: e.kind, file: e.file, added: e.added ?? null, removed: e.removed ?? null, at: parseTs(e.at) }))
      .reverse();

    const totalChanged = workspaces.reduce((s, w) => s + w.changedCount, 0);
    const totalRepos = workspaces.filter(w => w.isRepo).length;
    const latestCommit = workspaces.flatMap(w => w.commits || []).sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null;

    const councilProjects = Array.isArray(truth?.extras?.councilProjects) ? truth.extras.councilProjects : [];
    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      workspaces,
      councilProjects,
      fileEdits,
      totalChanged,
      totalRepos,
      latestCommit,
      empty: workspaces.length === 0 && councilProjects.length === 0,
    };
  }

  function cardSummaryCode(truth, now = Date.now()) {
    const c = mapCode(truth, now);
    if (!c.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (c.empty) return { primary: '0 workspace', trend: 'Belum terhubung', status: 'Kosong', tone: 'muted' };
    const primary = c.workspaces[0]?.branch ? `${c.workspaces[0].branch.slice(0, 14)}` : `${c.workspaces.length} ruang`;
    const trend = c.totalChanged > 0 ? `${c.totalChanged} berkas berubah` : 'Pohon bersih';
    return { primary, trend, status: c.totalChanged > 0 ? 'Modifikasi' : 'Bersih', tone: c.totalChanged > 0 ? 'warn' : 'ok' };
  }

  // =========================================================================
  // WAVE B — MODULE 12: MATA DEWA (Card Face ONLY — Stage Untouched)
  // =========================================================================
  const MATADEWA_LAYERS = ['earthquakes', 'disasters', 'weather', 'cyclones', 'airQuality', 'launches', 'satellites', 'flights', 'imagery', 'alerts'];

  function cardSummaryMataDewa(truth, now = Date.now()) {
    if (truth?.status !== 'CONNECTED') return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    const mdw = truth?.matadewa || null;
    if (!mdw) return { primary: '0 lapisan', trend: 'Belum terbaca', status: 'Kosong', tone: 'muted' };
    if (mdw.consent !== true) return { primary: 'Izin nonaktif', trend: 'Aktifkan di Control', status: 'Terkunci', tone: 'muted' };
    const activeLayers = MATADEWA_LAYERS.filter(k => mdw[k] != null).length;
    const ts = parseTs(mdw.fetchedAt) || parseTs(truth?.presence?.asOf);
    const age = ageMs(ts, now);
    const stale = age == null || age > 120000;
    const ageStr = age == null ? 'belum sinkron' : (age < 60000 ? `${Math.floor(age / 1000)} dtk lalu` : `${Math.floor(age / 60000)} mnt lalu`);
    return {
      primary: `${activeLayers}/${MATADEWA_LAYERS.length} lapisan`,
      trend: stale ? `Stale · ${ageStr}` : `Segar · ${ageStr}`,
      status: stale ? 'Stale' : 'Aktif',
      tone: activeLayers === 0 ? 'muted' : (stale ? 'warn' : 'ok'),
    };
  }

  // =========================================================================
  // PROJECTS & 3D FOUNDRY (Owner Spatial Command + Kraton Kosmik Foundry — 100% Real Core Data)
  // =========================================================================
  const FOUNDRY_WORKER_DEFS = [
    { id: 'claudecode', name: 'Claude Code', icon: 'sparkles', role: 'Core Patch & Refactor', endpoint: 'http://127.0.0.1:29623/mcp', tool: 'mcp_worker', matchRe: /claude[-_ ]?code|claudecode|^claude$/i },
    { id: 'codex', name: 'Codex', icon: 'terminal', role: 'Test & Sandbox CLI', endpoint: 'http://127.0.0.1:29623/mcp', tool: 'mcp_worker', matchRe: /codex/i },
    { id: 'antigravity', name: 'Antigravity', icon: 'orbit', role: 'UI & 3D Shader Build', endpoint: 'http://127.0.0.1:29623/mcp', tool: 'mcp_worker', matchRe: /antigravity|^agy$/i },
    { id: 'opencode', name: 'OpenCode', icon: 'code-2', role: 'Schema & API Engine', endpoint: 'http://127.0.0.1:29623/mcp', tool: 'mcp_worker', matchRe: /open[-_ ]?code/i },
    { id: 'hermes', name: 'Hermes', icon: 'send', role: 'Deploy & Telemetry', endpoint: 'http://127.0.0.1:29623/mcp', tool: 'mcp_worker', matchRe: /hermes/i },
  ];

  const PANDAWA_ACTOR_LABELS = {
    damar: 'Damar',
    puntadewa: 'Puntadewa',
    werkudara: 'Werkudara',
    janaka: 'Janaka',
    nakula: 'Nakula',
    sadewa: 'Sadewa',
    owner: 'Owner',
  };

  function fmtClockShort(ts) {
    const ms = parseTs(ts);
    if (ms == null) return '--:--:--';
    const d = new Date(ms);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function fmtClockHm(ts) {
    const full = fmtClockShort(ts);
    return full === '--:--:--' ? '--:--' : full.slice(0, 5);
  }

  function formatActorName(rawActor, rawSource) {
    const a = String(rawActor || '').trim();
    if (!a) return rawSource ? String(rawSource).toUpperCase() : 'Core';
    const low = a.toLowerCase();
    if (PANDAWA_ACTOR_LABELS[low]) return PANDAWA_ACTOR_LABELS[low];
    if (low.startsWith('mcp-')) return 'MCP · ' + a.slice(0, 12);
    return a.charAt(0).toUpperCase() + a.slice(1);
  }

  function formatWerkudaraRow(r) {
    const t = parseTs(r?.t);
    const time = fmtClockShort(t);
    const timeShort = fmtClockHm(t);
    const source = String(r?.source || 'core');
    const rawActor = r?.actor || r?.member || source;
    const actor = formatActorName(rawActor, source);
    const kind = String(r?.kind || 'event');
    const tool = r?.tool ? String(r.tool) : null;
    const status = r?.status ? String(r.status) : null;
    const detail = String(r?.detail || r?.summary || r?.verdict || r?.error || '').replace(/\s+/g, ' ').trim();
    const headParts = [`${source}/${String(rawActor || '-').slice(0, 24)}`, kind];
    if (tool) headParts.push(tool);
    if (status) headParts.push(`[${status}]`);
    const bodyText = detail || (tool ? `${kind} ${tool}${status ? ' -> ' + status : ''}` : `${kind}${status ? ' (' + status + ')' : ''}`);
    const ttyLine = `[${time}] ${headParts.join(' ')}${detail ? ' :: ' + detail : ''}`;
    return {
      t,
      time,
      timeShort,
      source,
      rawActor: String(rawActor || '').toLowerCase(),
      actor,
      kind,
      tool,
      status,
      sessionId: r?.sessionId ? String(r.sessionId) : null,
      discussionId: r?.discussionId ? String(r.discussionId) : null,
      turnId: r?.turnId ? String(r.turnId) : null,
      msg: bodyText,
      ttyLine,
    };
  }

  function mapProjects(truth, now = Date.now()) {
    const connected = truth?.status === 'CONNECTED';
    const lifecycle = String(truth?.presence?.lifecycle || (connected ? 'READY' : 'OFFLINE'));
    const asOf = parseTs(truth?.projectsLive?.fetchedAt) || parseTs(truth?.presence?.asOf);
    const pl = truth?.projectsLive || null;
    const ml = truth?.missionsLive || null;

    const rawExecMode = String(pl?.execMode || 'build').toLowerCase();
    const execMode = ['build', 'rnd', 'maint'].includes(rawExecMode) ? rawExecMode : 'build';

    // 1. Real council-projects (Pandawa Council or Manual Input approved by Owner)
    const rawProjects = Array.isArray(pl?.projects) ? pl.projects
      : (Array.isArray(truth?.extras?.councilProjects) ? truth.extras.councilProjects
      : (Array.isArray(ml?.approvedProjects) ? ml.approvedProjects : []));

    const projects = rawProjects.map(p => {
      const id = String(p.projectId || p.id || '');
      const title = String(p.title || 'Project Council').trim();
      const domain = String(p.domain || 'Pandawa Council').trim();
      const mission = String(p.mission || p.desc || '').trim();
      const isManual = p.source === 'manual' || /\[PROJECT MANUAL/i.test(title + ' ' + mission) || (!p.caseId && /manual/i.test(domain));
      const source = isManual ? 'manual' : 'council';
      const projectKind = p.projectKind === 'improvement' ? 'improvement' : 'new';
      const rawStatus = String(p.status || 'ACTIVE').toUpperCase();
      const status = ['COMPLETED', 'DONE', 'ARCHIVED', 'SELESAI'].includes(rawStatus) ? 'done'
        : (['REVIEW', 'TESTING', 'QA'].includes(rawStatus) ? 'review'
        : (['STRATEGY', 'PENDING'].includes(rawStatus) ? 'strategy' : 'building'));
      const statusText = status === 'done' ? 'Selesai'
        : (status === 'review' ? 'Review'
        : (status === 'strategy' ? 'Strategi Council' : (projectKind === 'improvement' ? 'Aktif · Perbaikan' : 'Aktif · Council')));
      const progress = typeof p.progress === 'number' && Number.isFinite(p.progress)
        ? Math.max(0, Math.min(100, Math.round(p.progress)))
        : (status === 'done' ? 100 : null);
      const strategy = Array.isArray(p.strategy) ? p.strategy.map(s => ({
        agent: String(s.agent || '').toLowerCase(),
        label: String(s.label || s.agent || 'Pandawa'),
        detail: String(s.detail || ''),
      })) : [];
      const dataRequirements = Array.isArray(p.dataRequirements) ? p.dataRequirements.map(String) : [];
      const approvedAt = parseTs(p.approvedAt) || parseTs(p.createdAt) || null;
      const updatedAt = parseTs(p.updatedAt) || approvedAt;
      return {
        id,
        projectId: id,
        proposalId: p.proposalId || null,
        discussionId: p.discussionId || null,
        caseId: p.caseId || null,
        title,
        domain,
        source,
        sourceLabel: source === 'manual' ? 'INPUT MANUAL' : 'PANDAWA COUNCIL',
        modeBadge: projectKind === 'improvement' ? 'IMPROVE' : (source === 'manual' ? 'MANUAL' : 'COUNCIL'),
        projectKind,
        rawStatus,
        status,
        statusText,
        progress,
        folderPath: String(p.targetDir || p.folderPath || ''),
        mission,
        desc: mission || 'Project resmi terdaftar di council-projects.',
        strategy,
        dataRequirements,
        ownerNote: p.ownerNote ? String(p.ownerNote) : null,
        approvedAt,
        updatedAt,
      };
    }).filter(p => p.id);

    const activeProjects = projects.filter(p => p.status !== 'done');
    const archiveProjects = projects.filter(p => p.status === 'done');

    // 2. Real council-proposals & running discussions
    const rawPendingProps = Array.isArray(pl?.pendingProposals) ? pl.pendingProposals
      : (ml?.projectProposal ? [ml.projectProposal] : []);
    const pendingProposals = rawPendingProps.map(pr => ({
      id: String(pr.proposalId || pr.id || ''),
      proposalId: String(pr.proposalId || pr.id || ''),
      discussionId: pr.discussionId ? String(pr.discussionId) : null,
      title: String(pr.title || 'Pengajuan Pandawa Council').trim(),
      domain: String(pr.domain || 'Pandawa Council').trim(),
      mission: String(pr.mission || pr.synthesis || '').trim(),
      basis: String(pr.basis || '').trim(),
      dissent: String(pr.dissent || '').trim(),
      literature: Array.isArray(pr.literature) ? pr.literature : [],
      hypotheses: Array.isArray(pr.hypotheses) ? pr.hypotheses : [],
      qualityGate: pr.qualityGate && typeof pr.qualityGate === 'object' ? pr.qualityGate : null,
      suggestedRoot: pr.suggestedRoot ? String(pr.suggestedRoot) : null,
      packages: Array.isArray(pr.packages) ? pr.packages : [],
      dataRequirements: Array.isArray(pr.dataRequirements) ? pr.dataRequirements : [],
      autonomous: pr.autonomous === true,
      createdAt: parseTs(pr.createdAt || pr.at) || null,
      status: String(pr.status || 'PENDING_OWNER'),
    })).filter(pr => pr.id);

    const allProposals = Array.isArray(pl?.proposals) ? pl.proposals : pendingProposals;
    const revisionProposalsCount = allProposals.filter(pr => pr && pr.status === 'REVISION_REQUESTED').length;

    const rawDiscussions = Array.isArray(pl?.discussions) ? pl.discussions
      : (Array.isArray(ml?.discussions) ? ml.discussions : []);
    const discussions = rawDiscussions.map(d => {
      const id = String(d.discussionId || d.id || '');
      const state = String(d.state || 'UNKNOWN').toUpperCase();
      const evs = Array.isArray(d.events) ? d.events : (Array.isArray(d.messages) ? d.messages : []);
      const normalizedEvents = evs.map(e => {
        const evType = String(e.type || (e.turnKind === 'interjection' ? 'interjection' : (e.tag?.includes('TOOL') ? 'tool_step' : 'message')));
        const rawMember = e.member || e.speaker || (['chair_challenge', 'synthesis'].includes(evType) ? 'damar' : '');
        return {
          type: evType,
          turnKind: e.turnKind ? String(e.turnKind) : null,
          member: String(rawMember).toLowerCase(),
          memberName: e.memberName || e.speakerName || null,
          memberRole: e.memberRole || e.speakerRole || null,
          targetMember: e.targetMember || e.interruptedBy ? String(e.targetMember || e.interruptedBy).toLowerCase() : null,
          tool: e.tool ? String(e.tool) : null,
          text: String(e.summary || e.text || e.reason || '').trim(),
          round: Number.isSafeInteger(e.round) ? e.round : (Number.isSafeInteger(d.round) ? d.round : 1),
          at: parseTs(e.t || e.at) || parseTs(d.updatedAt) || null,
        };
      });
      return {
        id,
        discussionId: id,
        topic: String(d.topic || 'Diskusi Pandawa Council').trim(),
        state,
        round: Number.isSafeInteger(d.round) ? d.round : 1,
        maxRounds: Number.isSafeInteger(d.maxRounds || d.of) ? (d.maxRounds || d.of) : null,
        autonomous: d.autonomous === true,
        caseId: d.caseId ? String(d.caseId) : null,
        updatedAt: parseTs(d.updatedAt) || null,
        events: normalizedEvents,
      };
    }).filter(d => d.id);

    const runningDiscussions = discussions.filter(d => d.state === 'RUNNING');

    // Combined Council Queue (pending Owner ACC proposals + currently running discussions)
    const queue = [
      ...pendingProposals.map(pr => ({
        kind: 'proposal',
        id: pr.proposalId,
        title: pr.title,
        domain: pr.domain,
        badge: 'MENUNGGU ACC',
        subtitle: pr.mission ? pr.mission.slice(0, 140) : 'Brief selesai disusun Pandawa Council · menunggu keputusan Owner.',
        suggestedRoot: pr.suggestedRoot,
        at: pr.createdAt,
        proposal: pr,
      })),
      ...runningDiscussions.map(d => ({
        kind: 'discussion',
        id: d.discussionId,
        title: d.topic,
        domain: d.autonomous ? 'Diskusi Otonom' : 'Diskusi Manual',
        badge: `RONDE ${d.round}${d.maxRounds ? '/' + d.maxRounds : ''}`,
        subtitle: 'Sedang dibahas secara berantai oleh anggota Pandawa Council.',
        suggestedRoot: null,
        at: d.updatedAt,
        discussion: d,
      })),
    ];

    // 3. Werkudara Unified Activity Journal (chronological & reverse-chronological)
    const rawJournal = Array.isArray(pl?.werkudaraActivity) ? pl.werkudaraActivity : [];
    const journalChrono = rawJournal
      .filter(r => r && typeof r === 'object')
      .map(formatWerkudaraRow)
      .sort((a, b) => (a.t || 0) - (b.t || 0));
    const journalNewestFirst = [...journalChrono].reverse();

    // 4. Real MCP Worker Mesh & Delegations (Temuan 6: filter dead-session stale delegations honestly)
    const DELEGATION_FRESH_MS = 10 * 60 * 1000;
    const NON_TERMINAL_DELEGATION_STATES = new Set(['running', 'delivered', 'queued', 'in_progress']);
    const hbArr = Array.isArray(truth?.coreHeartbeat) ? truth.coreHeartbeat : [];
    const lastHb = hbArr.length ? hbArr[hbArr.length - 1] : null;
    const lastOkHb = [...hbArr].reverse().find(b => b && b.ok !== false && typeof b.rttMs === 'number' && Number.isFinite(b.rttMs)) || null;
    const rttMs = typeof lastHb?.rttMs === 'number' && Number.isFinite(lastHb.rttMs)
      ? Math.max(0, Math.round(lastHb.rttMs))
      : (lastOkHb ? Math.max(0, Math.round(lastOkHb.rttMs)) : null);

    const mw = pl?.mcpWorkers || null;
    const mcpEndpoint = mw?.endpoint || 'http://127.0.0.1:29623/mcp';
    const mcpAvailable = connected && mw?.available === true;
    const rawSessions = Array.isArray(mw?.sessions) ? mw.sessions : [];
    const rawDelegations = Array.isArray(mw?.delegations) ? mw.delegations : [];
    const rawNotifs = Array.isArray(mw?.notifications) ? mw.notifications : [];

    const allLiveSessions = rawSessions.filter(s => s && s.state !== 'disconnected');
    const allLiveSessionIds = new Set(allLiveSessions.map(s => s.sessionId).filter(Boolean));

    const matchWorkerDef = (def, harness, clientName, workerId) => {
      const hay = `${harness || ''} ${clientName || ''} ${workerId || ''}`.trim();
      return def.matchRe.test(hay);
    };

    const classifyDelegation = (d) => {
      if (!d || typeof d !== 'object') return null;
      const stateLower = String(d.state || '').toLowerCase();
      const nonTerminal = NON_TERMINAL_DELEGATION_STATES.has(stateLower);
      const ts = parseTs(d.updatedAt ?? d.deliveredAt ?? d.createdAt);
      const isFresh = ts != null && (now - ts) >= 0 && (now - ts) <= DELEGATION_FRESH_MS;
      const sessionAlive = Boolean(d.sessionId && allLiveSessionIds.has(d.sessionId));
      const eligibleActive = nonTerminal && (sessionAlive || isFresh);
      const stale = nonTerminal && !eligibleActive;
      return {
        ...d,
        ts,
        stateLower,
        nonTerminal,
        sessionAlive,
        isFresh,
        eligibleActive,
        stale,
        historyLabel: stale ? 'Riwayat lama · Sesi tidak lagi terhubung' : null,
      };
    };

    const classifiedDelegations = rawDelegations.map(classifyDelegation).filter(Boolean);
    const activeDelegationsAll = classifiedDelegations.filter(d => d.eligibleActive);
    const staleDelegationsAll = classifiedDelegations.filter(d => d.stale);

    const foundryWorkers = FOUNDRY_WORKER_DEFS.map(def => {
      const sessions = allLiveSessions.filter(s => matchWorkerDef(def, s.harness, s.clientName, s.sessionId));
      const sessionIds = new Set(sessions.map(s => s.sessionId).filter(Boolean));
      const workerConnected = sessions.length > 0;
      const primarySession = sessions[0] || null;
      const rawLatency = primarySession ? (primarySession.latencyMs ?? primarySession.rttMs) : null;
      const sessionLatencyMs = workerConnected && typeof rawLatency === 'number' && Number.isFinite(rawLatency) && rawLatency >= 0
        ? Math.round(rawLatency)
        : null;

      const workerDelegations = classifiedDelegations.filter(d =>
        (d.sessionId && sessionIds.has(d.sessionId)) || matchWorkerDef(def, d.harness, d.clientName, d.workerId)
      );
      const staleWorkerDelegations = workerDelegations.filter(d =>
        d.stale || (d.nonTerminal && d.sessionId && !sessionIds.has(d.sessionId) && !d.isFresh)
      );
      // Active ONLY when Damar has a genuinely live delegation (owned by this worker's connected session, or fresh without a dead foreign session)
      const activeDelegations = workerConnected
        ? workerDelegations.filter(d => {
            if (!d.nonTerminal) return false;
            if (d.sessionId) {
              if (sessionIds.has(d.sessionId)) return true;
              // Foreign/dead sessionId: only count if fresh AND that session isn't owned by a different live worker
              return !allLiveSessionIds.has(d.sessionId) && d.isFresh;
            }
            return d.isFresh;
          })
        : [];
      const sessionBusy = sessions.some(s =>
        s.state === 'running'
        || s.state === 'waiting'
        || ((s.pendingDelegations || 0) > 0 && activeDelegations.some(d => d.sessionId === s.sessionId))
      );
      const active = workerConnected && (activeDelegations.length > 0 || sessionBusy);

      const outputLines = [];
      if (active) {
        for (const d of activeDelegations.slice(-4)) {
          const ts = fmtClockShort(d.updatedAt || d.createdAt);
          outputLines.push(`[${ts}] DELEGASI (${String(d.state || 'aktif').toUpperCase()}): ${d.task}`);
          if (d.result) outputLines.push(`[${ts}] ✓ ${d.result}`);
          if (d.error) outputLines.push(`[${ts}] ✕ ${d.error}`);
        }
        for (const n of rawNotifs.filter(x => x && ((x.sessionId && sessionIds.has(x.sessionId)) || matchWorkerDef(def, x.harness, x.clientName, ''))).slice(-4)) {
          outputLines.push(`[${fmtClockShort(n.at)}] [${n.kind}] ${n.title ? n.title + ': ' : ''}${n.message || ''}`);
        }
        for (const jr of journalChrono.filter(x => x.source === 'mcp' && x.sessionId && sessionIds.has(x.sessionId)).slice(-5)) {
          outputLines.push(`[${jr.time}] mcp/${jr.tool || jr.kind} -> ${jr.status || 'ok'}${jr.msg && jr.msg !== jr.kind ? ' · ' + jr.msg : ''}`);
        }
        if (!outputLines.length && primarySession) {
          outputLines.push(`[${fmtClockShort(primarySession.lastSeenAt)}] Sesi ${primarySession.sessionId} sedang aktif (${primarySession.state}).`);
          if (primarySession.detail) outputLines.push(primarySession.detail);
        }
      }

      const activeDel = activeDelegations[activeDelegations.length - 1] || null;
      return {
        id: def.id,
        name: def.name,
        icon: def.icon,
        role: def.role,
        endpoint: mcpEndpoint,
        tool: activeDel?.requestedBy ? `delegasi:${activeDel.requestedBy}` : def.tool,
        connected: workerConnected,
        active,
        latencyMs: sessionLatencyMs,
        sessionId: primarySession ? primarySession.sessionId : 'IDLE',
        clientName: primarySession ? primarySession.clientName : null,
        lastSeenAt: primarySession ? primarySession.lastSeenAt : null,
        statusBadge: active ? 'AKTIF' : (workerConnected ? 'IDLE' : 'OFF'),
        taskTitle: active
          ? (activeDel?.task || primarySession?.detail || 'Delegasi aktif dari Damar')
          : (workerConnected ? 'Terhubung · Idle (Tidak ada delegasi aktif)' : 'Idle · Belum ada sesi worker terhubung'),
        staleDelegationsCount: staleWorkerDelegations.length,
        outputLines,
      };
    });

    // Dashboard Worker Mesh adds the Pandawa Sub-Agent Bus slot (6 chips matching owner's 2x3 grid)
    const activePandawaRuns = Array.isArray(ml?.active) ? ml.active : [];
    const pandawaBusy = runningDiscussions.length > 0 || activePandawaRuns.length > 0;
    const dashboardWorkers = [
      ...foundryWorkers,
      {
        id: 'pandawa',
        name: 'Pandawa Bus',
        icon: 'cpu',
        role: 'Sub-Agent Council Mesh',
        endpoint: 'core://pandawa-team',
        tool: 'pandawa_council',
        connected,
        active: connected && pandawaBusy,
        latencyMs: connected ? rttMs : null,
        sessionId: runningDiscussions[0]?.discussionId || 'pandawa-core',
        statusBadge: !connected ? 'OFF' : (pandawaBusy ? 'DISKUSI' : 'SIAGA'),
        taskTitle: !connected ? 'Core Terputus' : (runningDiscussions[0] ? `Diskusi: ${runningDiscussions[0].topic.slice(0, 60)}` : 'Siaga di Core'),
        staleDelegationsCount: 0,
        outputLines: [],
      },
    ];

    // 5. Real Pandawa & Damar states
    const activeTurns = Number(truth?.presence?.activity?.activeTurns || 0);
    const activeDisc = runningDiscussions[0] || null;
    const latestDiscMsgByMember = new Map();
    let latestSpeaker = null;
    if (activeDisc && Array.isArray(activeDisc.events)) {
      for (const ev of activeDisc.events) {
        if (ev.type === 'chair_return') {
          if (ev.text) latestDiscMsgByMember.set('damar', ev);
          latestSpeaker = 'damar';
          continue;
        }
        if (ev.member && ev.text) {
          latestDiscMsgByMember.set(ev.member, ev);
          if (
            ev.type === 'message'
            || ev.type === 'interjection'
            || ev.type === 'tool_step'
            || ev.type === 'chair_challenge'
            || ev.type === 'synthesis'
          ) {
            latestSpeaker = ev.member;
          }
        }
      }
    }

    const latestJournalByActor = new Map();
    for (const jr of journalChrono) {
      if (jr.rawActor) latestJournalByActor.set(jr.rawActor, jr);
    }

    const pandawaDefs = [
      { id: 'damar', name: 'Damar', role: 'Ketua & Penentu Keputusan' },
      { id: 'werkudara', name: 'Werkudara', role: 'Keamanan, infrastruktur & resiliensi' },
      { id: 'puntadewa', name: 'Puntadewa', role: 'Strategi, sintesis & arbitrase' },
      { id: 'janaka', name: 'Janaka', role: 'Rekayasa & implementasi' },
      { id: 'nakula', name: 'Nakula', role: 'Data, statistik & analitik spasial' },
      { id: 'sadewa', name: 'Sadewa', role: 'Riset, bukti & verifikasi' },
    ];

    const pandawaStates = {};
    for (const def of pandawaDefs) {
      const memberRun = activePandawaRuns.find(r => String(r.worker || '').toLowerCase() === def.id) || null;
      const discEv = latestDiscMsgByMember.get(def.id) || null;
      const jrEv = latestJournalByActor.get(def.id) || null;
      const jrRecent = jrEv && jrEv.t != null && (now - jrEv.t) <= 60000;

      if (!connected) {
        pandawaStates[def.id] = { ...def, active: false, speaking: false, stateLabel: 'Core Terputus', speech: '' };
        continue;
      }
      if (def.id === 'damar') {
        const activeWorker = foundryWorkers.find(w => w.active) || null;
        const stateLabel = activeTurns > 0
          ? `Memproses Giliran (${activeTurns} aktif)`
          : (activeDisc ? `Memimpin Diskusi · Ronde ${activeDisc.round}`
          : (activeWorker ? `Delegasi Aktif -> ${activeWorker.name}` : 'Siaga di Singgasana'));
        const speech = activeDisc && discEv?.text ? discEv.text.slice(0, 140) : (jrRecent ? jrEv.msg.slice(0, 140) : '');
        pandawaStates.damar = { ...def, active: activeTurns > 0 || Boolean(activeDisc) || Boolean(activeWorker), speaking: latestSpeaker === 'damar', stateLabel, speech, activeWorkerId: activeWorker?.id || null };
        continue;
      }
      if (def.id === 'werkudara') {
        const inDisc = Boolean(activeDisc);
        const patrolMode = truth?.cyber?.modePatroli === 'berkala' ? 'Patroli Berkala' : 'Pengawasan Aktif';
        const stateLabel = inDisc
          ? (latestSpeaker === 'werkudara' ? `Sedang Berbicara · Ronde ${activeDisc.round}` : `Berdiskusi · Ronde ${activeDisc.round}`)
          : (memberRun ? 'Menjalankan Pemeriksaan' : `Siaga · ${patrolMode}`);
        const speech = inDisc && discEv?.text ? discEv.text.slice(0, 140) : (jrRecent ? jrEv.msg.slice(0, 140) : '');
        pandawaStates.werkudara = { ...def, active: inDisc || Boolean(memberRun), speaking: latestSpeaker === 'werkudara', stateLabel, speech };
        continue;
      }
      const inDisc = Boolean(activeDisc);
      const isSpeaking = inDisc && latestSpeaker === def.id;
      const isActive = inDisc || Boolean(memberRun);
      const stateLabel = isSpeaking
        ? `Sedang Berbicara · Ronde ${activeDisc.round}`
        : (inDisc ? `Berdiskusi · Ronde ${activeDisc.round}`
        : (memberRun ? (memberRun.phase === 'RUNNING' ? 'Menjalankan Tugas Core' : 'Antrean Tugas Core') : 'Siaga'));
      const speech = inDisc && discEv?.text ? discEv.text.slice(0, 140) : (jrRecent ? jrEv.msg.slice(0, 140) : '');
      pandawaStates[def.id] = { ...def, active: isActive, speaking: isSpeaking, stateLabel, speech };
    }

    // 6. Real System Health (Core + Host)
    const pendingPerms = Number(truth?.presence?.activity?.pendingPermissions || 0);
    const queuedRuns = Number(ml?.counts?.queued || 0);
    const mcpPct = !connected ? null : (mcpAvailable ? 100 : 0);
    const queuePct = !connected ? null : Math.max(0, Math.min(100, 100 - pendingPerms * 15 - queuedRuns * 15 - (runningDiscussions.length >= 2 ? 20 : runningDiscussions.length * 8)));
    const cpuLoadPct = typeof truth?.host?.host?.cpuLoadPct === 'number' ? Math.max(0, Math.min(100, Math.round(truth.host.host.cpuLoadPct))) : null;
    const cpuPct = cpuLoadPct != null ? (100 - cpuLoadPct) : null;
    const diskUsedPct = typeof truth?.host?.host?.disk?.usedPct === 'number' ? Math.max(0, Math.min(100, Math.round(truth.host.host.disk.usedPct))) : null;
    const diskPct = diskUsedPct != null ? (100 - diskUsedPct) : null;
    const validAxes = [mcpPct, queuePct, cpuPct, diskPct].filter(v => typeof v === 'number');
    const overallPct = connected && validAxes.length ? Math.round(validAxes.reduce((a, b) => a + b, 0) / validAxes.length) : null;
    const healthLabel = !connected ? 'TERPUTUS'
      : (overallPct == null ? lifecycle
      : (overallPct >= 85 ? 'OPTIMAL' : (overallPct >= 65 ? 'TERBEBAN' : 'PERHATIAN')));

    // 7. Honest KPIs
    const reviewCount = activeProjects.filter(p => p.status === 'review').length + revisionProposalsCount;
    const strategyCount = pendingProposals.length + runningDiscussions.length;
    const kpis = {
      total: projects.length,
      active: activeProjects.length,
      review: reviewCount,
      done: archiveProjects.length,
      strategy: strategyCount,
      pendingProposals: pendingProposals.length,
      runningDiscussions: runningDiscussions.length,
    };

    return {
      connected,
      lifecycle,
      asOf,
      ageMs: ageMs(asOf, now),
      execMode,
      mcpEndpoint,
      mcpAvailable,
      projects,
      activeProjects,
      archiveProjects,
      pendingProposals,
      runningDiscussions,
      discussions,
      queue,
      activeDelegations: activeDelegationsAll,
      staleDelegations: staleDelegationsAll,
      kpis,
      health: {
        overallPct,
        label: healthLabel,
        mcpPct,
        queuePct,
        cpuPct,
        cpuLoadPct,
        diskPct,
        diskUsedPct,
        ramUsedGb: truth?.host?.host?.ramUsedGb ?? null,
        ramTotalGb: truth?.host?.host?.ramTotalGb ?? null,
        rttMs,
      },
      foundryWorkers,
      dashboardWorkers,
      pandawaStates,
      teamList: pandawaDefs.map(d => pandawaStates[d.id]),
      werkudaraLogsChrono: journalChrono,
      werkudaraLogsNewest: journalNewestFirst,
      empty: projects.length === 0 && queue.length === 0,
    };
  }

  function cardSummaryProjects(truth, now = Date.now()) {
    const m = mapProjects(truth, now);
    if (!m.connected) return { primary: '—', trend: truth?.status === 'NOT_CONNECTED' ? 'Core offline' : 'Data telat, cek terakhir belum membuktikan Core mati', status: truth?.status === 'NOT_CONNECTED' ? 'Terputus' : 'Belum diketahui', tone: truth?.status === 'NOT_CONNECTED' ? 'crit' : 'warn' };
    if (m.kpis.pendingProposals > 0) {
      return {
        primary: `${m.kpis.active} project`,
        trend: `${m.kpis.pendingProposals} menunggu ACC`,
        status: 'Perlu ACC',
        tone: 'warn',
      };
    }
    if (m.kpis.total === 0) {
      return {
        primary: '0 project',
        trend: m.kpis.runningDiscussions > 0 ? `${m.kpis.runningDiscussions} diskusi berjalan` : 'Siap di Council',
        status: m.kpis.runningDiscussions > 0 ? 'Diskusi' : 'Kosong',
        tone: m.kpis.runningDiscussions > 0 ? 'ok' : 'muted',
      };
    }
    return {
      primary: `${m.kpis.active} aktif`,
      trend: `${m.kpis.total} total · ${m.execMode.toUpperCase()}`,
      status: 'Aktif',
      tone: 'ok',
    };
  }

  function formatCaptureFrameStatus(capturedAt, now = Date.now()) {
    const ms = parseTs(capturedAt);
    if (ms == null) {
      return { valid: false, capturedAt: null, ageMs: null, ageSec: null, stale: false, clockText: '--:--:--', ageLabel: null, statusText: 'Tangkapan belum tersedia' };
    }
    const diffMs = Math.max(0, now - ms);
    const ageSec = Math.floor(diffMs / 1000);
    const stale = diffMs > 30000;
    const clockText = fmtClockShort(ms);
    let ageLabel;
    if (ageSec < 60) {
      ageLabel = `bingkai ${ageSec} dtk lalu`;
    } else if (ageSec < 3600) {
      const mins = Math.floor(ageSec / 60);
      const rem = ageSec % 60;
      ageLabel = rem > 0 ? `bingkai ${mins} mnt ${rem} dtk lalu` : `bingkai ${mins} mnt lalu`;
    } else {
      const hrs = Math.floor(ageSec / 3600);
      ageLabel = `bingkai ${hrs} jam lalu`;
    }
    const statusText = stale ? ageLabel : `TANGKAPAN ASLI · ${clockText}`;
    return {
      valid: true,
      capturedAt: ms,
      ageMs: diffMs,
      ageSec,
      stale,
      clockText,
      ageLabel,
      statusText,
    };
  }

  // =========================================================================
  // PROJECTS3 — PURE CORE-DRIVEN 3D CHARACTER & WORKER MOTION DERIVATION
  // =========================================================================
  const PANDAWA_RING_IDS = ['puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa'];
  const WERKUDARA_ALERT_KINDS = new Set(['teguran', 'review', 'verdict', 'telaah', 'catatan']);

  function lerpAngleShortest(cur, tgt, alpha) {
    const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 0.16;
    const c = Number.isFinite(cur) ? cur : 0;
    const g = Number.isFinite(tgt) ? tgt : c;
    let d = ((g - c + Math.PI) % (Math.PI * 2));
    if (d < 0) d += Math.PI * 2;
    d -= Math.PI;
    return c + d * a;
  }

  function isWerkudaraAlertRow(row) {
    if (!row || typeof row !== 'object') return false;
    const src = String(row.source || '').toLowerCase();
    const kind = String(row.kind || '').toLowerCase();
    return src === 'werkudara' && WERKUDARA_ALERT_KINDS.has(kind);
  }

  function werkudaraRowKey(row) {
    return `${row.t ?? 'na'}|${row.kind || ''}|${row.rawActor || ''}|${String(row.msg || row.ttyLine || '').slice(0, 120)}`;
  }

  function createWerkudaraAlertTracker({ alertDurationMs = 3400, freshBootWindowMs = 8000 } = {}) {
    let initialized = false;
    let alertUntil = 0;
    let lastAlertRow = null;
    const seenKeys = new Set();

    function trimSeen() {
      if (seenKeys.size <= 600) return;
      const keep = [...seenKeys].slice(-400);
      seenKeys.clear();
      for (const k of keep) seenKeys.add(k);
    }

    function getState(now = Date.now()) {
      const active = now < alertUntil;
      return {
        alertActive: active,
        alertUntil,
        remainingMs: active ? Math.max(0, alertUntil - now) : 0,
        alertRow: active ? lastAlertRow : null,
      };
    }

    function observe(logsChrono, now = Date.now()) {
      const rows = Array.isArray(logsChrono) ? logsChrono : [];
      const matching = rows.filter(isWerkudaraAlertRow);

      if (!initialized) {
        initialized = true;
        for (const r of matching) seenKeys.add(werkudaraRowKey(r));
        const newest = matching.length ? matching[matching.length - 1] : null;
        if (newest && newest.t != null && (now - newest.t) >= 0 && (now - newest.t) <= freshBootWindowMs) {
          alertUntil = now + alertDurationMs;
          lastAlertRow = newest;
        }
        return getState(now);
      }

      let newestUnseen = null;
      for (const r of matching) {
        const key = werkudaraRowKey(r);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          newestUnseen = r;
        }
      }
      trimSeen();
      if (newestUnseen) {
        alertUntil = now + alertDurationMs;
        lastAlertRow = newestUnseen;
      }
      return getState(now);
    }

    return Object.freeze({ observe, getState });
  }

  function deriveFoundryMotion(mappedProjects, opts = {}) {
    const mp = (mappedProjects && typeof mappedProjects === 'object') ? mappedProjects : null;
    const psMap = (mp?.pandawaStates && typeof mp.pandawaStates === 'object') ? mp.pandawaStates : {};
    const workersArr = Array.isArray(mp?.foundryWorkers) ? mp.foundryWorkers : [];
    const hasRunningDiscussion = (Array.isArray(mp?.runningDiscussions) && mp.runningDiscussions.length > 0)
      || PANDAWA_RING_IDS.some(id => /\b(?:Berdiskusi|Sedang Berbicara)\b/i.test(String(psMap[id]?.stateLabel || '')))
      || /\bMemimpin Diskusi\b/i.test(String(psMap.damar?.stateLabel || ''));

    const speakingPandawaId = PANDAWA_RING_IDS.find(id => psMap[id]?.speaking === true) || null;
    const speakingActorId = speakingPandawaId || (psMap.damar?.speaking === true ? 'damar' : null);

    // 1. Workers (5 docks)
    const workers = {};
    for (const def of FOUNDRY_WORKER_DEFS) {
      const fw = workersArr.find(w => w && w.id === def.id) || null;
      const wConnected = Boolean(fw && fw.connected === true && fw.statusBadge !== 'OFF');
      const wActive = Boolean(wConnected && (fw.active === true || fw.statusBadge === 'AKTIF'));
      const mode = wActive ? 'working' : (wConnected ? 'idle' : 'off');
      workers[def.id] = {
        id: def.id,
        mode,
        connected: wConnected,
        active: wActive,
        statusBadge: fw?.statusBadge || (wActive ? 'AKTIF' : (wConnected ? 'IDLE' : 'OFF')),
        loops: mode === 'working',
        dimmed: mode === 'off',
      };
    }

    // 2. Damar (Sovereign Orchestrator)
    const dps = psMap.damar || null;
    const dLabel = String(dps?.stateLabel || '');
    const activeWorkerId = (() => {
      if (!dps || dps.active !== true) return null;
      if (dps.activeWorkerId && workers[dps.activeWorkerId]) {
        if (workersArr.length === 0 || workers[dps.activeWorkerId].active) return dps.activeWorkerId;
      }
      const anyActiveWorker = FOUNDRY_WORKER_DEFS.find(d => workers[d.id]?.active);
      return anyActiveWorker ? anyActiveWorker.id : null;
    })();

    let damar;
    if (!dps || dps.active !== true) {
      damar = {
        id: 'damar',
        mode: 'idle',
        active: false,
        speaking: false,
        seated: true,
        station: 'throne_seat',
        targetWorkerId: null,
        addressedActorId: null,
        facingTarget: 'forge',
        channelEnergy: false,
        loops: false,
      };
    } else if (activeWorkerId) {
      damar = {
        id: 'damar',
        mode: 'delegate_worker',
        active: true,
        speaking: Boolean(dps.speaking),
        seated: false,
        station: 'worker_dock',
        targetWorkerId: activeWorkerId,
        addressedActorId: activeWorkerId,
        facingTarget: `worker:${activeWorkerId}`,
        channelEnergy: true,
        loops: true,
      };
    } else {
      const isDisc = hasRunningDiscussion || /\bMemimpin Diskusi\b/i.test(dLabel);
      const addressed = speakingPandawaId || 'forge';
      damar = {
        id: 'damar',
        mode: isDisc ? 'lead_discussion' : 'process_turn',
        active: true,
        speaking: Boolean(dps.speaking),
        seated: false,
        station: 'throne_dais',
        targetWorkerId: null,
        addressedActorId: speakingPandawaId || 'forge',
        facingTarget: speakingPandawaId ? `pandawa:${speakingPandawaId}` : 'forge',
        channelEnergy: true,
        loops: true,
      };
      void addressed;
    }

    // 3. Pandawa Members (Puntadewa, Janaka, Nakula, Sadewa + Werkudara)
    const pandawa = {};
    for (const id of PANDAWA_RING_IDS) {
      const ps = psMap[id] || null;
      const label = String(ps?.stateLabel || '');

      if (id === 'werkudara') {
        const wInDisc = Boolean(ps && ps.active === true && (hasRunningDiscussion || ps.speaking === true || /\b(?:Berdiskusi|Sedang Berbicara)\b/i.test(label)));
        const wPatrol = Boolean(ps && !wInDisc && !/Core Terputus/i.test(label) && (/\b(?:Patroli|Pemeriksaan)\b/i.test(label) || ps.active === true));
        let baseMode = 'idle';
        let baseStation = 'alcove';
        let baseFacing = 'forge';
        let baseChannel = false;
        let baseLoops = false;

        if (wInDisc) {
          if (ps.speaking === true) {
            baseMode = 'council_speaking';
            baseStation = 'council_ring';
            baseFacing = 'damar';
            baseChannel = true;
            baseLoops = true;
          } else {
            baseMode = 'council_listening';
            baseStation = 'council_ring';
            baseFacing = 'forge';
            baseChannel = true;
            baseLoops = true;
          }
        } else if (wPatrol) {
          baseMode = 'patrol';
          baseStation = 'patrol_route';
          baseFacing = 'patrol_heading';
          baseChannel = false;
          baseLoops = true;
        }

        const alertNow = Boolean(opts?.alertActive && ps && !/Core Terputus/i.test(label));
        const alertActor = String(opts?.alertRow?.rawActor || '').toLowerCase();
        const alertFacing = (alertActor && alertActor !== 'werkudara' && (alertActor === 'damar' || PANDAWA_RING_IDS.includes(alertActor)))
          ? (alertActor === 'damar' ? 'damar' : `pandawa:${alertActor}`)
          : 'forge';

        pandawa.werkudara = {
          id: 'werkudara',
          mode: alertNow ? 'alert_stance' : baseMode,
          baseMode,
          active: alertNow || baseMode !== 'idle',
          speaking: Boolean(wInDisc && ps?.speaking === true),
          station: alertNow ? 'current' : baseStation,
          facingTarget: alertNow ? alertFacing : baseFacing,
          attentionTarget: speakingPandawaId && speakingPandawaId !== 'werkudara' ? `pandawa:${speakingPandawaId}` : 'damar',
          channelEnergy: alertNow ? false : baseChannel,
          loops: alertNow ? true : baseLoops,
          alertActive: alertNow,
        };
        continue;
      }

      if (!ps || ps.active !== true) {
        pandawa[id] = {
          id,
          mode: 'idle',
          baseMode: 'idle',
          active: false,
          speaking: false,
          station: 'alcove',
          facingTarget: 'forge',
          attentionTarget: null,
          channelEnergy: false,
          loops: false,
          alertActive: false,
        };
        continue;
      }

      const inDisc = Boolean(hasRunningDiscussion || ps.speaking === true || /\b(?:Berdiskusi|Sedang Berbicara)\b/i.test(label));
      if (inDisc && ps.speaking === true) {
        pandawa[id] = {
          id,
          mode: 'council_speaking',
          baseMode: 'council_speaking',
          active: true,
          speaking: true,
          station: 'council_ring',
          facingTarget: 'damar',
          attentionTarget: 'damar',
          channelEnergy: true,
          loops: true,
          alertActive: false,
        };
      } else if (inDisc) {
        pandawa[id] = {
          id,
          mode: 'council_listening',
          baseMode: 'council_listening',
          active: true,
          speaking: false,
          station: 'council_ring',
          facingTarget: 'forge',
          attentionTarget: speakingPandawaId ? `pandawa:${speakingPandawaId}` : 'damar',
          channelEnergy: true,
          loops: true,
          alertActive: false,
        };
      } else {
        pandawa[id] = {
          id,
          mode: 'work_station',
          baseMode: 'work_station',
          active: true,
          speaking: false,
          station: 'alcove',
          facingTarget: 'forge',
          attentionTarget: 'forge',
          channelEnergy: false,
          loops: true,
          alertActive: false,
        };
      }
    }

    return {
      hasRunningDiscussion,
      speakingActorId,
      damar,
      pandawa,
      workers,
    };
  }

  function sampleHeroMotionPose(mode, tSec = 0, phase = 0) {
    const t = Number.isFinite(tSec) ? tSec : 0;
    const p = Number.isFinite(phase) ? phase : 0;

    if (mode === 'lead_discussion' || mode === 'process_turn') {
      const w1 = Math.sin(t * 2.3 + p);
      const w2 = Math.cos(t * 1.7 + p);
      const cad = Math.sin(t * 3.6 + p);
      return {
        hipsOffset: [w2 * 0.018, 0],
        hips: [-0.03, w2 * 0.07, w2 * 0.025],
        spine: [-0.05 + w1 * 0.03, -w2 * 0.06, 0],
        chest: [-0.04 + w1 * 0.04, Math.sin(t * 1.9 + p) * 0.07, 0],
        neck: [0.04 + cad * 0.03, Math.sin(t * 1.5 + p) * 0.11, 0],
        head: [0.04 + Math.sin(t * 2.9 + p) * 0.06, Math.cos(t * 1.3 + p) * 0.14, Math.sin(t * 1.8 + p) * 0.03],
        thighL: [-0.08, 0.08, -0.05], shinL: [0.14, 0, 0], footL: [0, 0, 0],
        thighR: [0.06, -0.08, 0.05], shinR: [0.10, 0, 0], footR: [0, 0, 0],
        shoulderL: [-0.04, 0, -0.08],
        upperArmL: [-0.72 + w2 * 0.16, 0.16 + w1 * 0.08, -0.36 + w2 * 0.06],
        foreArmL: [-0.58 + Math.sin(t * 3.1 + p) * 0.18, -0.12, -0.08],
        handL: [0.18 + Math.cos(t * 4.2 + p) * 0.14, 0, 0],
        shoulderR: [-0.08 + w1 * 0.04, 0, 0.10],
        upperArmR: [-0.96 + cad * 0.22, -0.14 + w2 * 0.12, 0.30 - w1 * 0.08],
        foreArmR: [-0.46 + Math.cos(t * 3.8 + p) * 0.24, 0.14, 0.08],
        handR: [0.22 + Math.sin(t * 4.8 + p) * 0.18, 0, 0.06 * cad],
        floatLift: 0,
        clothSpeed: 1.1,
        clothUpdraft: 0.65,
        mandalaSpin: 1.15,
        mandalaOpacity: 0.68,
      };
    }

    if (mode === 'delegate_worker') {
      const w1 = Math.sin(t * 2.8 + p);
      const beat = Math.sin(t * 4.4 + p);
      const sweep = Math.cos(t * 2.1 + p);
      return {
        hipsOffset: [sweep * 0.02, 0],
        hips: [-0.04, sweep * 0.08, 0.02 * w1],
        spine: [-0.04 + w1 * 0.03, -sweep * 0.05, 0],
        chest: [-0.05 + w1 * 0.035, sweep * 0.09, 0],
        neck: [0.03 + beat * 0.025, Math.sin(t * 1.8 + p) * 0.09, 0],
        head: [0.02 + Math.sin(t * 3.2 + p) * 0.05, Math.cos(t * 1.6 + p) * 0.11, 0],
        thighL: [-0.10, 0.09, -0.05], shinL: [0.16, 0, 0], footL: [0, 0, 0],
        thighR: [0.08, -0.09, 0.05], shinR: [0.12, 0, 0], footR: [0, 0, 0],
        shoulderL: [-0.03, 0, -0.06],
        upperArmL: [-0.44 - w1 * 0.14, 0.14, -0.44],
        foreArmL: [-0.68 + Math.sin(t * 3.4 + p) * 0.16, -0.14, -0.08],
        handL: [0.12 + Math.cos(t * 4.0 + p) * 0.10, 0, 0],
        shoulderR: [-0.10, 0, 0.12],
        upperArmR: [-1.08 + beat * 0.18, -0.10 + sweep * 0.14, 0.26],
        foreArmR: [-0.34 + Math.cos(t * 4.4 + p) * 0.22, 0.10, 0.06],
        handR: [0.20 + Math.sin(t * 5.6 + p) * 0.16, 0, 0],
        floatLift: 0,
        clothSpeed: 1.25,
        clothUpdraft: 0.75,
        mandalaSpin: 1.35,
        mandalaOpacity: 0.74,
      };
    }

    if (mode === 'council_speaking') {
      const sp1 = Math.sin(t * 4.6 + p);
      const sp2 = Math.cos(t * 3.3 + p);
      const sw = Math.sin(t * 1.6 + p);
      return {
        hipsOffset: [sw * 0.02, 0],
        hips: [-0.04, sw * 0.09, sw * 0.03],
        spine: [-0.04 + sp2 * 0.035, -sw * 0.06, 0],
        chest: [-0.03 + sp1 * 0.04, Math.sin(t * 2.2 + p) * 0.10, 0],
        neck: [0.04 + sp2 * 0.04, Math.sin(t * 2.6 + p) * 0.12, 0],
        head: [0.05 + Math.sin(t * 5.2 + p) * 0.075, Math.cos(t * 2.4 + p) * 0.15, Math.sin(t * 3.1 + p) * 0.04],
        thighL: [-0.14, 0.10, -0.06], shinL: [0.24, 0, 0], footL: [0.02, 0, 0],
        thighR: [-0.20, -0.10, 0.06], shinR: [0.30, 0, 0], footR: [0.03, 0, 0],
        shoulderL: [-0.05 * (0.5 + 0.5 * sp2), 0, -0.08],
        upperArmL: [-0.68 + sp2 * 0.24, 0.18 + sw * 0.10, -0.36 + sp1 * 0.07],
        foreArmL: [-0.56 + Math.sin(t * 4.6 + 0.9 + p) * 0.26, -0.18, -0.08],
        handL: [0.16 + Math.cos(t * 5.8 + p) * 0.20, 0, -0.06 * sp1],
        shoulderR: [-0.07 * (0.5 + 0.5 * sp1), 0, 0.09],
        upperArmR: [-0.86 + sp1 * 0.28, -0.16 - sw * 0.10, 0.32 - sp2 * 0.08],
        foreArmR: [-0.52 + Math.cos(t * 4.9 + p) * 0.28, 0.18, 0.08],
        handR: [0.20 + Math.sin(t * 6.1 + p) * 0.22, 0, 0.08 * sp2],
        floatLift: 0.18 + Math.sin(t * 2.2 + p) * 0.06,
        clothSpeed: 1.15,
        clothUpdraft: 0.85,
        mandalaSpin: 1.45,
        mandalaOpacity: 0.82,
      };
    }

    if (mode === 'council_listening') {
      const flt = Math.sin(t * 2.4 + p);
      const ch1 = Math.sin(t * 4.2 + p);
      const ch2 = Math.cos(t * 4.2 + p);
      const nod = Math.sin(t * 2.7 + p * 1.3);
      return {
        hipsOffset: [Math.sin(t * 1.2 + p) * 0.015, 0],
        hips: [-0.08, Math.sin(t * 1.2 + p) * 0.08, 0],
        spine: [-0.10 + flt * 0.025, Math.cos(t * 1.4 + p) * 0.05, 0],
        chest: [-0.06 + flt * 0.035, Math.sin(t * 1.6 + p) * 0.06, 0],
        neck: [0.08 + nod * 0.035, Math.sin(t * 1.1 + p) * 0.12, 0],
        head: [0.05 + nod * 0.055, Math.sin(t * 0.95 + p) * 0.16, Math.cos(t * 1.3 + p) * 0.03],
        thighL: [-0.24, 0.12, -0.08], shinL: [0.38, 0, 0], footL: [0.04, 0, 0],
        thighR: [-0.38, -0.12, 0.08], shinR: [0.52, 0, 0], footR: [0.06, 0, 0],
        shoulderL: [-0.06, 0, -0.08],
        upperArmL: [-1.12 + ch1 * 0.15, 0.18 + flt * 0.06, -0.28],
        foreArmL: [-0.34 + ch2 * 0.16, -0.08, -0.10],
        handL: [0.18 + ch1 * 0.14, 0, 0],
        shoulderR: [-0.06, 0, 0.08],
        upperArmR: [-1.12 + ch2 * 0.15, -0.18 - flt * 0.06, 0.28],
        foreArmR: [-0.34 + ch1 * 0.16, 0.08, 0.10],
        handR: [0.18 + ch2 * 0.14, 0, 0],
        floatLift: 0.42 + flt * 0.12,
        clothSpeed: 1.2,
        clothUpdraft: 1.15,
        mandalaSpin: 1.4,
        mandalaOpacity: 0.78,
      };
    }

    if (mode === 'work_station') {
      const wk1 = Math.sin(t * 3.8 + p);
      const wk2 = Math.cos(t * 3.1 + p);
      const scan = Math.sin(t * 1.9 + p);
      return {
        hipsOffset: [scan * 0.016, 0],
        hips: [0.02, scan * 0.05, 0],
        spine: [0.06 + wk2 * 0.025, -scan * 0.04, 0],
        chest: [0.05 + wk1 * 0.03, scan * 0.08, 0],
        neck: [0.06, scan * 0.12, 0],
        head: [0.08 + Math.sin(t * 3.4 + p) * 0.05, Math.cos(t * 2.1 + p) * 0.14, 0],
        thighL: [-0.06, 0.08, -0.04], shinL: [0.12, 0, 0], footL: [0, 0, 0],
        thighR: [-0.08, -0.08, 0.04], shinR: [0.14, 0, 0], footR: [0, 0, 0],
        shoulderL: [-0.04, 0, -0.07],
        upperArmL: [-0.56 + wk1 * 0.16, 0.22, -0.40],
        foreArmL: [-0.78 + wk2 * 0.22, -0.22, -0.08],
        handL: [0.14 + Math.sin(t * 6.4 + p) * 0.16, 0, 0],
        shoulderR: [-0.04, 0, 0.07],
        upperArmR: [-0.62 - wk1 * 0.16, -0.22, 0.40],
        foreArmR: [-0.74 - wk2 * 0.22, 0.22, 0.08],
        handR: [0.14 + Math.cos(t * 6.4 + p) * 0.16, 0, 0],
        floatLift: 0,
        clothSpeed: 0.85,
        clothUpdraft: 0.45,
        mandalaSpin: 0.95,
        mandalaOpacity: 0.56,
      };
    }

    if (mode === 'alert_stance') {
      const al1 = Math.sin(t * 4.8 + p);
      const scan = Math.sin(t * 3.2 + p);
      return {
        hipsOffset: [0, 0],
        hips: [-0.06, scan * 0.06, 0],
        spine: [-0.07 + al1 * 0.03, -scan * 0.04, 0],
        chest: [-0.08 + al1 * 0.04, scan * 0.09, 0],
        neck: [0.03, scan * 0.16, 0],
        head: [-0.03 + al1 * 0.04, scan * 0.22, 0],
        thighL: [-0.18, 0.16, -0.10], shinL: [0.24, 0, 0], footL: [0, 0, 0],
        thighR: [-0.22, -0.16, 0.10], shinR: [0.28, 0, 0], footR: [0, 0, 0],
        shoulderL: [-0.04, 0, -0.10],
        upperArmL: [-0.36 + al1 * 0.10, 0.16, -0.38],
        foreArmL: [-0.82 + Math.cos(t * 4.8 + p) * 0.12, -0.18, -0.10],
        handL: [0.10, 0, 0],
        shoulderR: [-0.12, 0, 0.14],
        upperArmR: [-1.04 + al1 * 0.18, -0.14, 0.24],
        foreArmR: [-0.54 + Math.cos(t * 5.2 + p) * 0.18, 0.12, 0.08],
        handR: [0.18 + al1 * 0.14, 0, 0],
        floatLift: 0,
        clothSpeed: 1.35,
        clothUpdraft: 0.85,
        mandalaSpin: 1.6,
        mandalaOpacity: 0.86,
      };
    }

    // Default: calm organic human idle
    const br = Math.sin(t * 1.85 + p);
    const sway = Math.sin(t * 0.72 + p);
    return {
      hipsOffset: [sway * 0.015, 0],
      hips: [0, sway * 0.03, sway * 0.02],
      spine: [br * 0.018, -sway * 0.02, -sway * 0.015],
      chest: [br * 0.024, 0, 0],
      neck: [-br * 0.015, Math.sin(t * 0.65 + p) * 0.10, 0],
      head: [Math.sin(t * 0.95 + p) * 0.04, Math.sin(t * 0.55 + p) * 0.16, Math.cos(t * 0.7 + p) * 0.03],
      thighL: [0.02, 0.05, -0.02], shinL: [0.04, 0, 0], footL: [0, 0, 0],
      thighR: [-0.02, -0.05, 0.02], shinR: [0.04, 0, 0], footR: [0, 0, 0],
      shoulderL: [0, 0, -0.05 - br * 0.02],
      upperArmL: [0.06, 0, -0.60],
      foreArmL: [-0.22, 0, -0.08],
      handL: [0, 0, 0],
      shoulderR: [0, 0, 0.05 + br * 0.02],
      upperArmR: [0.06, 0, 0.60],
      foreArmR: [-0.22, 0, 0.08],
      handR: [0, 0, 0],
      floatLift: 0,
      clothSpeed: 0.25,
      clothUpdraft: 0,
      mandalaSpin: 0.22,
      mandalaOpacity: 0.14,
    };
  }

  function sampleWorkerMotionPose(mode, tSec = 0, idx = 0) {
    const t = Number.isFinite(tSec) ? tSec : 0;
    const k = Number.isFinite(idx) ? idx : 0;

    if (mode === 'working') {
      const kL = Math.sin(t * 11.5 + k * 1.7) * 0.20 + Math.sin(t * 5.3 + k) * 0.10;
      const kR = Math.cos(t * 12.3 + k * 2.1) * 0.20 + Math.cos(t * 4.7 + k) * 0.10;
      const sweep = Math.sin(t * 2.4 + k * 0.9);
      return {
        droidY: 1.54 + Math.sin(t * 4.2 + k) * 0.055,
        droidZ: 0.26 + Math.cos(t * 2.1 + k) * 0.03,
        droidRotX: -0.11 + Math.sin(t * 3.4 + k) * 0.035,
        droidRotY: sweep * 0.15,
        droidRotZ: Math.cos(t * 2.8 + k) * 0.035,
        armL: [-0.32 + kL, 0.10 + sweep * 0.08, -0.05],
        armR: [-0.32 + kR, -0.10 + sweep * 0.08, 0.05],
        foreArmL: [-0.24 - kL * 0.85, 0.08 * Math.cos(t * 6.2 + k), 0],
        foreArmR: [-0.24 - kR * 0.85, -0.08 * Math.sin(t * 6.6 + k), 0],
        wingFlutter: 0.08 + Math.sin(t * 7.5 + k) * 0.05,
        emissiveScale: 1.35 + Math.sin(t * 6.0 + k) * 0.22,
      };
    }

    if (mode === 'idle') {
      return {
        droidY: 1.44 + Math.sin(t * 2.1 + k * 1.1) * 0.07,
        droidZ: 0.42,
        droidRotX: Math.sin(t * 1.4 + k) * 0.02,
        droidRotY: Math.sin(t * 0.85 + k * 1.3) * 0.07,
        droidRotZ: Math.cos(t * 1.1 + k) * 0.02,
        armL: [0, 0, 0],
        armR: [0, 0, 0],
        foreArmL: [0, 0, 0],
        foreArmR: [0, 0, 0],
        wingFlutter: Math.sin(t * 1.8 + k) * 0.02,
        emissiveScale: 0.72,
      };
    }

    // Disconnected (OFF): completely still and dimmed — honest powered-off dock
    return {
      droidY: 0.96,
      droidZ: 0.42,
      droidRotX: 0,
      droidRotY: 0,
      droidRotZ: 0,
      armL: [0, 0, 0],
      armR: [0, 0, 0],
      foreArmL: [0, 0, 0],
      foreArmR: [0, 0, 0],
      wingFlutter: 0,
      emissiveScale: 0.06,
    };
  }

  return Object.freeze({
    parseTs,
    ageMs,
    FOUNDRY_WORKER_DEFS,
    formatCaptureFrameStatus,
    lerpAngleShortest,
    isWerkudaraAlertRow,
    createWerkudaraAlertTracker,
    deriveFoundryMotion,
    sampleHeroMotionPose,
    sampleWorkerMotionPose,
    mapMemory,
    sliceMemoryAt,
    cardSummaryMemory,
    mapAuthority,
    cardSummaryAuthority,
    mapModels,
    cardSummaryModels,
    mapReActStream,
    mapCapabilities,
    cardSummaryCapabilities,
    mapDevices,
    cardSummaryDevices,
    mapDiagnostics,
    cardSummaryDiagnostics,
    mapVoice,
    cardSummaryVoice,
    mapMissions,
    resolveCouncilAgent,
    cardSummaryMissions,
    mapAutomation,
    cardSummaryAutomation,
    mapFinance,
    cardSummaryFinance,
    mapCode,
    cardSummaryCode,
    mapProjects,
    cardSummaryProjects,
    cardSummaryMataDewa,
  });
});
