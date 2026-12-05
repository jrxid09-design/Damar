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
      memoryEntities: rawLinks.map(l => ({ memoryId: Number(l.memory_id), entityId: Number(l.entity_id), role: String(l.role || 'mentions') })),
      replayQueue,
      invalidatedCount: memories.filter(m => m.invalidAt != null).length + edges.filter(ed => ed.supersededAt != null || ed.validTo != null).length,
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
    if (!m.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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
    if (!a.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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
      providers,
      totalCatalogModels,
      staleCount,
      autonomyKey,
      autonomyVector,
      usage: truth?.extras?.usage || null,
      empty: providers.length === 0,
    };
  }

  function cardSummaryModels(truth, now = Date.now()) {
    const m = mapModels(truth, now);
    if (!m.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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

    // Count real tool invocations from activityEvents
    const callCounts = new Map();
    const lastCalledAt = new Map();
    for (const ev of events) {
      if (!ev || !['read', 'edit', 'run', 'shell', 'permission'].includes(ev.kind)) continue;
      const toolName = String(ev.tool || ev.kind || '').toLowerCase();
      if (!toolName) continue;
      callCounts.set(toolName, (callCounts.get(toolName) || 0) + 1);
      const t = parseTs(ev.at) || now;
      lastCalledAt.set(toolName, Math.max(lastCalledAt.get(toolName) || 0, t));
    }

    const matchCalls = (id, tools = []) => {
      const lowId = String(id || '').toLowerCase();
      let count = 0, lastAt = null;
      for (const [tName, c] of callCounts.entries()) {
        const hit = tName === lowId || tName.startsWith(lowId + '__') || tName.includes(lowId)
          || tools.some(x => String(x).toLowerCase() === tName);
        if (hit) {
          count += c;
          const lt = lastCalledAt.get(tName);
          if (lt && (!lastAt || lt > lastAt)) lastAt = lt;
        }
      }
      return { count, lastAt };
    };

    const nodes = [];
    for (const s of (kap?.mcpServers || [])) {
      const m = matchCalls(s.id, s.tools);
      nodes.push({
        id: 'mcp:' + s.id, name: s.id, group: 'mcp', control: 'Model may call',
        transport: s.transport || 'stdio', running: s.running === true,
        toolCount: s.tools.length, invokedCount: m.count, invoked: m.count > 0, lastCalledAt: m.lastAt,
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
        lastError: null,
      });
    }
    for (const p of (kap?.plugins || [])) {
      const m = matchCalls(p.id || p.name, []);
      nodes.push({
        id: 'plugin:' + (p.id || p.name), name: p.name || p.id, group: 'plugin', control: 'App supplies',
        transport: p.source || 'builtin', running: p.loaded === true,
        toolCount: p.toolCount || 0, invokedCount: m.count, invoked: m.count > 0, lastCalledAt: m.lastAt,
        lastError: null,
      });
    }
    for (const sk of (kap?.skills || [])) {
      const m = matchCalls(sk.name, []);
      nodes.push({
        id: 'skill:' + sk.name, name: sk.name, group: 'skill', control: 'User invokes',
        transport: 'local', running: sk.enabled !== false,
        toolCount: 0, invokedCount: m.count, invoked: m.count > 0, lastCalledAt: m.lastAt,
        lastError: null,
      });
    }

    const activeInvokedNodes = nodes.filter(n => n.invoked).length;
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
      activeInvokedNodes,
      totalCalls,
      reactStream,
      empty: nodes.length === 0 && !summary,
    };
  }

  function cardSummaryCapabilities(truth, now = Date.now()) {
    const c = mapCapabilities(truth, now);
    if (!c.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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
    if (!d.connected && d.counts.total === 0) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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
    if (!d.connected) return { primary: 'FLATLINE', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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
      engine: String(e.engine || 'unknown'),
      preset: e.preset ? String(e.preset) : null,
      mode: e.mode ? String(e.mode) : mode,
      fallbackUsed: e.fallbackUsed === true,
      fallbackReason: e.fallbackReason ? String(e.fallbackReason) : null,
      peakAmp: typeof e.peakAmp === 'number' ? e.peakAmp : null,
      durationMs: typeof e.durationMs === 'number' ? e.durationMs : null,
      waveform: Array.isArray(e.waveform) ? e.waveform.slice(0, 96).map(Number).filter(Number.isFinite) : [],
      at: parseTs(e.at),
    }));

    const latestEvent = events.length ? events[events.length - 1] : null;
    const fallbackEvents = events.filter(e => e.fallbackUsed);
    const activeFallback = latestEvent?.fallbackUsed === true;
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
      fallbackCount: fallbackEvents.length,
      latestEvent,
      activeWaveform,
      events: [...events].reverse(),
      ttsCount: events.filter(e => e.kind === 'tts').length,
      sttCount: events.filter(e => e.kind === 'stt').length,
    };
  }

  function cardSummaryVoice(truth, now = Date.now()) {
    const v = mapVoice(truth, now);
    if (!v.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
    const primary = v.config.mode === 'provider' ? (v.config.providerVoice || 'provider') : v.config.preset.replace('supertonic-', '');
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
    damar:     { id: 'damar',     name: 'Damar',     code: 'CORE', role: 'Orchestrator' },
    puntadewa: { id: 'puntadewa', name: 'Puntadewa', code: 'P01',  role: 'Strategy' },
    werkudara: { id: 'werkudara', name: 'Werkudara', code: 'P02',  role: 'Execution' },
    janaka:    { id: 'janaka',    name: 'Janaka',    code: 'P03',  role: 'Architecture' },
    nakula:    { id: 'nakula',    name: 'Nakula',    code: 'P04',  role: 'Literature' },
    sadewa:    { id: 'sadewa',    name: 'Sadewa',    code: 'P05',  role: 'Risk & Proof' },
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
          const intr = msg.interruptedBy || msg.cutInFrom ? resolveCouncilAgent(msg.interruptedBy || msg.cutInFrom) : null;
          if (msg.literature) pushUnique(literature, msg.literature);
          if (msg.hypothesis) pushUnique(hypotheses, msg.hypothesis);
          stream.push({
            id: `disc-${d.id || idx}-m-${mIdx}`,
            speaker: sp,
            speakerName: COUNCIL_AGENT_META[sp]?.name || 'Damar',
            tag: String(msg.tag || (intr ? 'SELAAN INSTING' : 'DISKUSI PANDAWA')).toUpperCase(),
            evidence: msg.evidence || (d.topic ? `Topik: ${d.topic}` : null),
            text: String(msg.text || msg.content || ''),
            interruptedBy: intr,
            shot: msg.shot || (intr ? 'CLASH' : 'FOCUS'),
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
          tag: intr ? 'SELAAN INSTING' : (d.state === 'RUNNING' ? 'DISKUSI PANDAWA AKTIF' : `DISKUSI · ${String(d.state || 'STATUS').toUpperCase()}`),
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
    if (!m.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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
    if (!a.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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
    // Audit confirmed: Core currently has no personal finance/portfolio data source.
    const rawFin = truth?.extras?.finance || null;
    const hasSource = Boolean(rawFin && rawFin.available === true);

    const stages = [
      { step: 1, key: 'preparation', title: 'Preparation (Persiapan)', available: hasSource, status: hasSource ? 'Tersambung' : 'Belum terhubung', detail: 'Menentukan akun keuangan, mata uang, dan persetujuan akses baca-saja di Core.' },
      { step: 2, key: 'collection', title: 'Collection (Pengumpulan)', available: hasSource, status: hasSource ? 'Tersinkron' : 'Belum terhubung', detail: 'Belum ada feed transaksi, rekening, atau portofolio yang tersambung ke DAMAR Core.' },
      { step: 3, key: 'integration', title: 'Integration (Integrasi)', available: false, status: 'Menunggu Collection', detail: 'Deduplikasi lintas sumber dan pengelompokan kategori otomatis memerlukan data Collection asli.' },
      { step: 4, key: 'reflection', title: 'Reflection (Refleksi)', available: false, status: 'Menunggu Integrasi', detail: 'Aliran kas & pergeseran kategori hanya digambar dari transaksi nyata, tanpa simulasi.' },
      { step: 5, key: 'action', title: 'Action (Tindakan)', available: false, status: 'Menunggu Refleksi', detail: 'Target anggaran dan misi keuangan aktif setelah sumber data asli terhubung.' },
    ];

    return {
      connected,
      asOf,
      ageMs: ageMs(asOf, now),
      hasSource,
      stages,
    };
  }

  function cardSummaryFinance(truth, now = Date.now()) {
    const f = mapFinance(truth, now);
    if (!f.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
    if (!f.hasSource) return { primary: 'Belum terhubung', trend: '0/5 tahap aktif', status: 'Tanpa sumber', tone: 'muted' };
    return { primary: 'Terhubung', trend: 'Data asli aktif', status: 'Segar', tone: 'ok' };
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
    if (!c.connected) return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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
    if (truth?.status !== 'CONNECTED') return { primary: '—', trend: 'Core offline', status: 'Terputus', tone: 'crit' };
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

  return Object.freeze({
    parseTs,
    ageMs,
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
    cardSummaryMataDewa,
  });
});
