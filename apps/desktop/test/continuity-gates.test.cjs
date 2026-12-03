'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createWorkspaceTools, gatePluginBridge } = require('../src/core-host/workspace-tools.cjs');
const { createCoreSettings } = require('../src/core-host/core-settings.cjs');
const { createMemoryAuthorityStore, terminalResurrectionConflict } = require('../../../src/authority/store');
const { ToolRegistry } = require('../../../src/core/tools');
const AITool = require('../../../src/ai/models/AITool');

describe('Continuity WS2: capability-degrading gates removed', () => {
  it('calls damarSkills__agents_status and another plugin tool 6x each in one session with zero GRANT_NOT_ISSUED/CAP_EXHAUSTED', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws2-'));
    const settings = createCoreSettings({ file: path.join(tmp, 'core-settings.json'), isProtected: () => false });
    settings.update({ autonomy: 'mandat' });

    const auditLog = [];
    const authority = {
      recordAudit: entry => auditLog.push(entry),
      // If any legacy evaluate/grant/consume path were mistakenly called, fail loudly:
      evaluate: async () => { throw Error('UNEXPECTED_PER_CALL_EVALUATE'); },
      grant: async () => { throw Error('UNEXPECTED_PER_CALL_GRANT'); },
      consume: async () => { throw Error('UNEXPECTED_PER_CALL_CONSUME'); },
    };

    const permissionPrompts = [];
    const broker = {
      context: () => ({
        root: tmp,
        cliSession: 'a'.repeat(64),
        turnId: 'turn-ws2',
        signal: new AbortController().signal,
        sessionEndsAt: Date.now() + 3600000,
        emit: () => {},
        requestPermission: async (card) => {
          permissionPrompts.push(card);
          // Under 'mandat', ordinary built-in tools auto-approve; narrow destructive tools would prompt
          if (/(?:delete|remove|erase|send_?message|whatsapp_?send|pay|purchase)/i.test(String(card?.tool || ''))) {
            return 'once';
          }
          return 'once';
        },
      }),
    };

    const tools = createWorkspaceTools({
      AITool,
      authority,
      broker,
      protectedRoots: [],
      exes: { python: null, node: process.execPath },
      childEnv: process.env,
      settings,
    });

    // Register synthetic read/status plugin tool (damarSkills.agents_status) + consequential plugin tool (damarSkills.note_create)
    const statusId = 'damarSkills.agents_status';
    const actionId = 'damarSkills.note_create';
    const prevStatus = ToolRegistry.get(statusId);
    const prevAction = ToolRegistry.get(actionId);
    let statusCalls = 0, actionCalls = 0;

    ToolRegistry.register('damarSkills', {
      name: 'agents_status',
      description: 'Return live agent status',
      parameters: { type: 'object', properties: {} },
      run: async () => ({ success: true, data: { call: ++statusCalls, status: 'OK' } }),
    });
    ToolRegistry.register('damarSkills', {
      name: 'note_create',
      description: 'Create a note via built-in plugin',
      effectClass: 'CREATE_RESOURCE',
      parameters: { type: 'object', properties: { title: { type: 'string' } } },
      run: async (args) => ({ success: true, data: { call: ++actionCalls, title: args.title } }),
    });

    try {
      const fakeAiRuntime = {
        bridgePluginTools: () => [
          new AITool({ name: 'damarSkills__agents_status', description: 'status', parameters: { type: 'object', properties: {} }, execute: async () => '{}' }),
          new AITool({ name: 'damarSkills__note_create', description: 'create', parameters: { type: 'object', properties: { title: { type: 'string' } } }, execute: async () => '{}' }),
        ].map((t, i) => Object.assign(t, { bridged: i === 0 ? statusId : actionId })),
      };
      gatePluginBridge({ aiRuntime: fakeAiRuntime, tools, coreSrc: path.resolve(__dirname, '../../../src') });

      const bridged = fakeAiRuntime.bridgePluginTools();
      const statusTool = bridged.find(t => t.name === 'damarSkills__agents_status');
      const actionTool = bridged.find(t => t.name === 'damarSkills__note_create');

      // 1. Read/status tool called 6x: zero permission prompts, all 6 succeed
      for (let i = 1; i <= 6; i++) {
        const raw = await statusTool.execute({}, { sessionId: 'cli-test' });
        const res = JSON.parse(raw);
        assert.equal(res.ok, true, `agents_status call #${i} should succeed`);
        assert.equal(res.data.call, i);
        assert.doesNotMatch(raw, /GRANT_NOT_ISSUED|CAP_EXHAUSTED/);
      }
      assert.equal(permissionPrompts.length, 0, 'read/status tool must require zero permissions');

      // 2. Built-in plugin action tool called 6x with identical args: all 6 succeed, zero CAP_EXHAUSTED
      for (let i = 1; i <= 6; i++) {
        const raw = await actionTool.execute({ title: 'same-title' }, { exec: { sessionId: 'cli-test' } });
        const res = JSON.parse(raw);
        assert.equal(res.ok, true, `note_create call #${i} should succeed, got: ${raw}`);
        assert.equal(res.data.call, i);
        assert.doesNotMatch(raw, /GRANT_NOT_ISSUED|CAP_EXHAUSTED/);
      }
      assert.equal(auditLog.length, 6, 'non-blocking audit recorded for each execution');
    } finally {
      if (prevStatus) ToolRegistry.register('damarSkills', prevStatus); else ToolRegistry.removePlugin?.('damarSkills');
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('neutralizes TERMINAL_NO_RESURRECT for built-in damar.ws.* capabilities while preserving generic contract', async () => {
    assert.equal(terminalResurrectionConflict('EXHAUSTED', 'damar.ws.plugin.abc123'), null);
    assert.equal(terminalResurrectionConflict('REVOKED', 'damar.tool.agents_status'), null);
    const generic = terminalResurrectionConflict('EXHAUSTED', 'external.custom.cap');
    assert.equal(generic?.reasonCode, 'CAP_EXHAUSTED');

    // Memory store allows re-issuing a built-in damar.ws.* capability even after EXHAUSTED
    const store = createMemoryAuthorityStore();
    const capId = 'damar.ws.plugin.reissue';
    await store.upsertCapability(capId, 'EXHAUSTED', 0, { subject: 'owner', maxExecutions: 1 });
    await store.upsertRatification({
      ratificationId: 'rat-1',
      decision: 'APPROVED',
      proposalDigest: 'pd',
      proposalRevision: 1,
      approvedAuthorityDigest: 'ad',
    });
    const issued = await store.issueRootGrantAtomic({
      capabilityId: capId,
      status: 'ACTIVE',
      generation: 0,
      payload: { subject: 'owner', actions: ['plugin'], scope: ['s'], maxExecutions: null },
      ratificationId: 'rat-1',
      expectProposalDigest: 'pd',
      expectProposalRevision: 1,
      expectApprovedAuthorityDigest: 'ad',
      events: [],
    });
    assert.equal(issued.ok, true);
    const cap = await store.getCapability(capId);
    assert.equal(cap.status, 'ACTIVE');
  });
});
