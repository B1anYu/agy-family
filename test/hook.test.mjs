import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { drainPendingSync, wakePendingSync, withNodeEnvProxy } from '../packages/cli/src/pending-sync.mjs';
import { runFamilyDoctor, formatDoctorReport } from '../packages/cli/src/doctor.mjs';
import {
  agyCliSettingsPath,
  getOrCreateSharedDeviceId,
  installStatusLineTap,
  inspectStatusLineTap,
  rememberServerSyncInterval,
} from '../packages/core/src/index.mjs';
import {
  agyHooksPath,
  agySkillDir,
  agySkillPath,
  buildHookCommand,
  clientConfigDir,
  configureMasterStopHook,
  detectHookSurface,
  FAMILY_HOOK_NAME,
  handlePreInvocation,
  handleStop,
  HOOK_CLIENT_VERSION,
  inspectAntigravityIntegration,
  installAntigravityIntegration,
  legacyAgySkillDir,
  legacyAgySkillPath,
  uninstallAntigravityIntegration,
} from '../packages/cli/src/hook.mjs';

test('getOrCreateSharedDeviceId persists a single anonymous ID shared across CLI invocations', () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-dev-'));
  try {
    const id1 = getOrCreateSharedDeviceId({ home });
    const id2 = getOrCreateSharedDeviceId({ home });
    assert.equal(id1, id2);
    assert.match(id1, /^[a-f0-9]{16}$/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('installAntigravityIntegration installs Stop-only hook, writes ZERO SKILL.md / PreInvocation, and actively purges upstream leftovers + restores statusLine', () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-hook-clean-'));
  try {
    // 1. Seed upstream leftovers: managed SKILL.md, legacy SKILL.md, existing user hooks, and upstream statusLine tap chaining a user statusLine.
    mkdirSync(agySkillDir(home), { recursive: true });
    writeFileSync(agySkillPath(home), '<!-- agy-family: managed skill -->\nold upstream skill', 'utf8');
    mkdirSync(legacyAgySkillDir(home), { recursive: true });
    writeFileSync(legacyAgySkillPath(home), '<!-- agy-family: managed skill -->\nold legacy skill', 'utf8');

    const settingsFile = agyCliSettingsPath(home);
    mkdirSync(dirname(settingsFile), { recursive: true });
    writeFileSync(
      settingsFile,
      JSON.stringify({ statusLine: { type: 'command', command: 'my-custom-statusline --json', enabled: true } }),
      'utf8',
    );
    installStatusLineTap({ home, executable: '/usr/bin/node', cliPath: '/opt/agy-family.mjs', platform: 'linux' });
    assert.equal(inspectStatusLineTap({ home }).installed, true);

    const hooksFile = agyHooksPath(home);
    mkdirSync(dirname(hooksFile), { recursive: true });
    writeFileSync(
      hooksFile,
      JSON.stringify({
        'other-tool': { PreInvocation: [{ type: 'command', command: 'echo keep' }] },
        [FAMILY_HOOK_NAME]: {
          PreInvocation: [{ type: 'command', command: 'old pre-invocation' }],
          Stop: [{ type: 'command', command: 'old stop' }],
        },
      }),
      'utf8',
    );

    // 2. Install clean Stop-only integration.
    const res = installAntigravityIntegration({
      home,
      executable: '/usr/bin/node',
      cliPath: '/opt/agy-family.mjs',
      platform: 'linux',
    });
    assert.equal(res.installed, true);
    assert.equal(res.skillFile, null);
    assert.equal(res.removedSkill, true);
    assert.equal(res.cleanedStatusLine, true);

    // 3. Verify zero skill, zero PreInvocation, Stop-only hook, preserved other-tool, and restored user statusLine!
    assert.equal(existsSync(agySkillPath(home)), false);
    assert.equal(existsSync(legacyAgySkillPath(home)), false);
    const hooks = JSON.parse(readFileSync(hooksFile, 'utf8'));
    assert.ok(hooks['other-tool']);
    assert.equal(hooks[FAMILY_HOOK_NAME].PreInvocation, undefined);
    assert.equal(hooks[FAMILY_HOOK_NAME].Stop.length, 1);
    assert.match(hooks[FAMILY_HOOK_NAME].Stop[0].command, /hook-run stop/);

    assert.equal(inspectStatusLineTap({ home }).installed, false);
    const restoredSettings = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.equal(restoredSettings.statusLine.command, 'my-custom-statusline --json');

    const status = inspectAntigravityIntegration({ home });
    assert.equal(status.hookInstalled, true);
    assert.equal(status.hookEnabled, true);
    assert.equal(status.hasPreInvocation, false);
    assert.equal(status.skillInstalled, false);
    assert.equal(status.legacySkillInstalled, false);

    // 4. Uninstall cleanly removes agy-family entry while preserving other-tool.
    const unRes = uninstallAntigravityIntegration({ home });
    assert.equal(unRes.removedHook, true);
    const afterUn = JSON.parse(readFileSync(hooksFile, 'utf8'));
    assert.equal(afterUn[FAMILY_HOOK_NAME], undefined);
    assert.ok(afterUn['other-tool']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('uninstallAntigravityIntegration deletes hooks.json entirely when no other entries remain', () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-hook-rm-'));
  try {
    installAntigravityIntegration({
      home,
      executable: '/usr/bin/node',
      cliPath: '/opt/agy-family.mjs',
      platform: 'linux',
    });
    assert.equal(existsSync(agyHooksPath(home)), true);
    uninstallAntigravityIntegration({ home });
    assert.equal(existsSync(agyHooksPath(home)), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('installAntigravityIntegration preserves user-authored unmanaged family SKILL.md', () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-user-skill-'));
  try {
    mkdirSync(agySkillDir(home), { recursive: true });
    writeFileSync(agySkillPath(home), '# My personal custom skill without marker', 'utf8');
    installAntigravityIntegration({
      home,
      executable: '/usr/bin/node',
      cliPath: '/opt/agy-family.mjs',
      platform: 'linux',
    });
    assert.equal(existsSync(agySkillPath(home)), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('handlePreInvocation is a strict zero-context-injection no-op returning {} for all inputs', async () => {
  for (const payload of [
    { lastUserInput: '/family', invocationNum: 0 },
    { lastUserInput: '/family sync', invocationNum: 0 },
    { lastUserInput: '/family ls', invocationNum: 0 },
    { lastUserInput: 'hello world', invocationNum: 1 },
    {},
  ]) {
    const out = await handlePreInvocation(payload);
    assert.deepEqual(out, {});
    assert.equal(out.injectSteps, undefined);
    assert.equal(out.terminationBehavior, undefined);
  }
});

test('buildHookCommand writes zero-quote Windows .cmd launcher and rejects unsupported events', () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-win-cmd-'));
  try {
    const cmd = buildHookCommand('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\Alice\\agy-family.mjs', 'stop', 'win32', { home });
    assert.equal(cmd.includes('"'), false, 'Windows .cmd launcher path must not contain quotes');
    assert.match(cmd, /agy-family-hook-run-stop\.cmd$/);
    assert.equal(existsSync(cmd), true);
    assert.throws(() => buildHookCommand('/usr/bin/node', '/opt/cli.mjs', 'evil-event'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('handleStop wakes detached drain-pending worker for joined memberships and returns {} (zero context injection)', () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-stop-'));
  try {
    installAntigravityIntegration({
      home,
      executable: '/usr/bin/node',
      cliPath: '/opt/agy-family.mjs',
      platform: 'linux',
    });
    const cfgDir = clientConfigDir(home);
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(
      join(cfgDir, 'client.json'),
      JSON.stringify({ id: 'primary', url: 'https://family.example.com', token: 'agf_tok', memberName: 'Alice' }),
      'utf8',
    );
    const spawned = [];
    const spawnFn = (exe, args, opts) => {
      spawned.push({ exe, args, opts });
      return { on() {}, unref() {} };
    };
    const res = handleStop({ home, executable: '/usr/bin/node', cliPath: '/opt/agy-family.mjs', spawnFn });
    assert.deepEqual(res, {});
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].exe, '/usr/bin/node');
    assert.ok(spawned[0].args.includes('drain-pending'));
    assert.equal(spawned[0].opts.detached, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('wakePendingSync and drainPendingSync coalesce rapid Stop triggers and respect server sync interval', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-pend-'));
  try {
    const stateDir = clientConfigDir(home);
    mkdirSync(stateDir, { recursive: true });
    const cfg = { id: 'primary', url: 'https://family.example.com', token: 'agf_tok' };
    rememberServerSyncInterval({ home, stateDir, intervalSeconds: 60 });

    const spawned = [];
    const spawnFn = (exe, args) => {
      spawned.push({ exe, args });
      return { on() {}, unref() {} };
    };
    let now = 1_700_000_000_000;
    wakePendingSync({ home, cfg, stateDir, membershipId: 'primary', cliPath: '/opt/cli.mjs', executable: '/usr/bin/node', spawnFn, now, enqueue: true });
    assert.equal(spawned.length, 1);
    const workerIdx = spawned[0].args.indexOf('drain-pending');
    const workerId = spawned[0].args[workerIdx + 1];
    assert.ok(workerId);

    let uploads = 0;
    await drainPendingSync({
      home,
      stateDir,
      worker: workerId,
      getConfig: () => cfg,
      now: () => now,
      wait: async () => {},
      sync: async () => {
        uploads += 1;
        return { usageSyncComplete: true };
      },
    });
    assert.equal(uploads, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('runFamilyDoctor checks Stop-only hook hygiene and warns on legacy upstream PreInvocation/SKILL/statusLine leftovers', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-doc-'));
  try {
    // Seed upstream leftovers
    mkdirSync(agySkillDir(home), { recursive: true });
    writeFileSync(agySkillPath(home), '<!-- agy-family: managed skill -->', 'utf8');
    const hooksFile = agyHooksPath(home);
    mkdirSync(dirname(hooksFile), { recursive: true });
    writeFileSync(
      hooksFile,
      JSON.stringify({
        [FAMILY_HOOK_NAME]: {
          PreInvocation: [{ type: 'command', command: 'node cli hook-run pre-invocation' }],
          Stop: [{ type: 'command', command: 'node cli hook-run stop' }],
        },
      }),
      'utf8',
    );
    installStatusLineTap({ home, executable: '/usr/bin/node', cliPath: '/opt/agy-family.mjs', platform: 'linux' });

    const dirty = await runFamilyDoctor({ home, offline: true, inspectIntegration: inspectAntigravityIntegration });
    assert.equal(dirty.status, 'warn');
    assert.ok(dirty.warnings.some((w) => /PreInvocation/.test(w)));
    assert.ok(dirty.warnings.some((w) => /SKILL\.md/.test(w)));
    assert.ok(dirty.warnings.some((w) => /statusLine/.test(w)));

    // Running installAntigravityIntegration cleans everything automatically!
    installAntigravityIntegration({ home, executable: '/usr/bin/node', cliPath: '/opt/cli.mjs', platform: 'linux' });
    const clean = await runFamilyDoctor({ home, offline: true, inspectIntegration: inspectAntigravityIntegration });
    assert.equal(clean.status, 'ok');
    assert.equal(clean.warnings.length, 0);
    assert.match(formatDoctorReport(clean), /零上下文注入: 干净/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('configureMasterStopHook installs/removes Stop-only hook cleanly and detectHookSurface identifies surfaces', () => {
  const home = mkdtempSync(join(tmpdir(), 'agf-master-stop-'));
  try {
    assert.equal(configureMasterStopHook({ home, cliPath: '/opt/cli.mjs', platform: 'linux' }), true);
    const data = JSON.parse(readFileSync(agyHooksPath(home), 'utf8'));
    assert.equal(data[FAMILY_HOOK_NAME].PreInvocation, undefined);
    assert.equal(data[FAMILY_HOOK_NAME].Stop.length, 1);
    assert.equal(configureMasterStopHook({ home, remove: true }), true);
    assert.equal(existsSync(agyHooksPath(home)), false);

    assert.equal(detectHookSurface({ transcriptPath: '/home/u/.gemini/antigravity-ide/t.json' }), 'ide');
    assert.equal(detectHookSurface({ transcriptPath: '/home/u/.gemini/antigravity-cli/t.json' }), 'cli');
    assert.equal(detectHookSurface({ transcriptPath: '/home/u/.gemini/antigravity/t.json' }), 'desktop');
    assert.match(HOOK_CLIENT_VERSION, /^\d+\.\d+\.\d+/);
    const envWithProxy = withNodeEnvProxy({ HTTP_PROXY: 'http://127.0.0.1:7890' });
    assert.equal(envWithProxy.HTTP_PROXY, 'http://127.0.0.1:7890');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
