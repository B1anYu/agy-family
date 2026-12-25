// Clean Stop-hook-only Antigravity integration for agy-family.
// Hard guarantee — ZERO model-context injection:
//   - Never writes ~/.gemini/config/skills/family/SKILL.md or PreInvocation hooks.
//   - Never injects prompts, errorMessage, systemMessage, or lock blocks into conversations.
//   - Never modifies ~/.gemini/antigravity-cli/settings.json statusLine (and actively restores/cleans
//     any upstream-installed skill, PreInvocation hook, or managed statusLine tap).
//   - Stop hook only queues a detached background delta sync of numeric usage metadata and returns `{}`.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  AGY_FAMILY_VERSION,
  buildWindowsNodeInvocation,
  claimAutoSyncSlot,
  normalizeBaseUrl,
  normalizeSha256Hex,
  removeWindowsCmdLaunchers,
  resolveMasterConfigForBoard,
  sameBoardUrl,
  uninstallStatusLineTap,
  winPathToFileUrlHref,
  writeWindowsCmdLauncher,
} from '../../core/src/index.mjs';
import { readHostsRegistry, resolveHostStateDir } from './host.mjs';
import { wakePendingSync, withNodeEnvProxy } from './pending-sync.mjs';
import {
  cancelAllPendingSyncs,
  clientConfigDir,
  readClientMemberships,
  readJsonSafe,
  resolveMembershipStateDir,
  writeJsonAtomic,
} from './client-state.mjs';

export { clientConfigDir };

export const FAMILY_HOOK_NAME = 'agy-family';
export const HOOK_CLIENT_VERSION = AGY_FAMILY_VERSION;
const MANAGED_SKILL_MARKER = '<!-- agy-family: managed skill -->';
const UPDATE_LOCK_TTL_MS = 180 * 1000;

function shQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

export function agyHooksPath(home = homedir()) {
  return join(home, '.gemini', 'config', 'hooks.json');
}

export function agySkillDir(home = homedir()) {
  return join(home, '.gemini', 'config', 'skills', 'family');
}

export function agySkillPath(home = homedir()) {
  return join(agySkillDir(home), 'SKILL.md');
}

export function legacyAgySkillDir(home = homedir()) {
  return join(home, '.gemini', 'skills', 'family');
}

export function legacyAgySkillPath(home = homedir()) {
  return join(legacyAgySkillDir(home), 'SKILL.md');
}

function isManagedSkillDir(dir) {
  const file = join(dir, 'SKILL.md');
  if (!existsSync(file)) return false;
  try {
    return readFileSync(file, 'utf8').includes(MANAGED_SKILL_MARKER);
  } catch {
    return false;
  }
}

const ALLOWED_HOOK_EVENTS = new Set(['pre-invocation', 'stop', 'statusline']);

export function buildHookCommand(executable, cliPath, eventArg, platform = process.platform, { home = '', env = process.env } = {}) {
  if (!ALLOWED_HOOK_EVENTS.has(eventArg)) {
    throw new Error(`Unsupported hook event: ${eventArg}`);
  }
  if (platform === 'win32') {
    const encodedUrl = Buffer.from(winPathToFileUrlHref(cliPath)).toString('base64');
    const inlineEval = `process.argv=['node','agy-family','hook-run','${eventArg}'];import(Buffer.from('${encodedUrl}','base64').toString())`;
    if (home) {
      return writeWindowsCmdLauncher({
        home,
        env,
        fileName: `agy-family-hook-run-${eventArg}.cmd`,
        executable,
        inlineEval,
      });
    }
    return buildWindowsNodeInvocation(executable, `-e "${inlineEval}"`);
  }
  return `${shQuote(executable)} ${shQuote(cliPath)} hook-run ${eventArg}`;
}

function readHooksFile(filePath) {
  if (!existsSync(filePath)) return { exists: false, data: {}, error: null };
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8').replace(/^﻿/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, data: null, error: 'hooks.json root must be a JSON object' };
    }
    return { exists: true, data: parsed, error: null };
  } catch (err) {
    return { exists: true, data: null, error: err?.message || 'Failed to parse hooks.json' };
  }
}

function stopCommand(executable, cliPath, platform, opts) {
  return [{ type: 'command', command: buildHookCommand(executable, cliPath, 'stop', platform, opts), timeout: 5 }];
}

function cleanupUpstreamInjections({ home = homedir(), env = process.env } = {}) {
  const skillDir = agySkillDir(home);
  const legacyDir = legacyAgySkillDir(home);
  let removedSkill = false;
  if (isManagedSkillDir(skillDir)) {
    rmSync(skillDir, { recursive: true, force: true });
    removedSkill = true;
  }
  if (legacyDir !== skillDir && isManagedSkillDir(legacyDir)) {
    rmSync(legacyDir, { recursive: true, force: true });
    removedSkill = true;
  }
  removeWindowsCmdLaunchers({
    home,
    env,
    fileNames: ['agy-family-hook-run-pre-invocation.cmd', 'agy-family-hook-run-statusline.cmd'],
  });
  let cleanedStatusLine = false;
  try {
    const sl = uninstallStatusLineTap({ home, env });
    cleanedStatusLine = Boolean(sl?.restored);
  } catch {}
  return { removedSkill, cleanedStatusLine };
}

// Binding a manager alone needs a Stop event without changing other hooks.
export function configureMasterStopHook({
  home = homedir(),
  executable = process.execPath,
  cliPath,
  platform = process.platform,
  remove = false,
  env = process.env,
} = {}) {
  const file = agyHooksPath(home);
  const { data, error } = readHooksFile(file);
  if (error) throw new Error(`Cannot update ${file}: ${error}`);
  const entry = data[FAMILY_HOOK_NAME];
  if (remove) {
    if (!entry || Object.keys(entry).length !== 1 || !entry.Stop?.[0]?.command?.includes('hook-run')) return false;
    delete data[FAMILY_HOOK_NAME];
    removeWindowsCmdLaunchers({ home, env, fileNames: ['agy-family-hook-run-stop.cmd'] });
    if (Object.keys(data).length === 0) {
      rmSync(file, { force: true });
      return true;
    }
  } else {
    if (entry || !cliPath) return false;
    data[FAMILY_HOOK_NAME] = { Stop: stopCommand(executable, cliPath, platform, { home, env }) };
  }
  writeJsonAtomic(file, data);
  return true;
}

export function installAntigravityIntegration({
  home = homedir(),
  executable = process.execPath,
  cliPath,
  platform = process.platform,
  env = process.env,
} = {}) {
  if (!cliPath) throw new Error('cliPath is required to install Antigravity hook.');

  // Zero model-context injection: actively purge any upstream skill, PreInvocation launcher,
  // and managed statusLine tap before writing our minimal Stop-only hook.
  const { removedSkill, cleanedStatusLine } = cleanupUpstreamInjections({ home, env });

  const hooksFile = agyHooksPath(home);
  const { data, error } = readHooksFile(hooksFile);
  if (error) {
    throw new Error(`Cannot update ${hooksFile}: ${error}`);
  }

  const nextHooks = {
    ...(data || {}),
    [FAMILY_HOOK_NAME]: {
      Stop: stopCommand(executable, cliPath, platform, { home, env }),
    },
  };
  writeJsonAtomic(hooksFile, nextHooks);

  return {
    hooksFile,
    skillFile: null,
    removedSkill,
    cleanedStatusLine,
    migratedLegacySkill: removedSkill,
    installed: true,
  };
}

export function uninstallAntigravityIntegration({ home = homedir(), env = process.env } = {}) {
  const hooksFile = agyHooksPath(home);
  const skillDir = agySkillDir(home);

  cancelAllPendingSyncs(home);
  const { removedSkill: removedManagedSkill, cleanedStatusLine } = cleanupUpstreamInjections({ home, env });
  removeWindowsCmdLaunchers({
    home,
    env,
    fileNames: ['agy-family-hook-run-stop.cmd'],
  });

  let removedHook = false;
  const { exists, data, error } = readHooksFile(hooksFile);
  if (exists && !error && data && Object.prototype.hasOwnProperty.call(data, FAMILY_HOOK_NAME)) {
    const next = { ...data };
    delete next[FAMILY_HOOK_NAME];
    if (Object.keys(next).length === 0) {
      rmSync(hooksFile, { force: true });
    } else {
      writeJsonAtomic(hooksFile, next);
    }
    removedHook = true;
  }

  let removedSkill = removedManagedSkill;
  if (existsSync(skillDir) && isManagedSkillDir(skillDir)) {
    rmSync(skillDir, { recursive: true, force: true });
    removedSkill = true;
  }

  return { hooksFile, skillDir, removedHook, removedSkill, cleanedStatusLine };
}

export function inspectAntigravityIntegration({ home = homedir() } = {}) {
  const hooksFile = agyHooksPath(home);
  const skillFile = agySkillPath(home);
  const legacySkillFile = legacyAgySkillPath(home);
  const { data, error } = readHooksFile(hooksFile);
  const entry = !error && data ? data[FAMILY_HOOK_NAME] : null;
  const hookInstalled = Boolean(entry && typeof entry === 'object' && Array.isArray(entry.Stop) && entry.Stop.length > 0);
  const hookEnabled = hookInstalled && entry.enabled !== false;
  const hasPreInvocation = Boolean(entry && typeof entry === 'object' && Array.isArray(entry.PreInvocation) && entry.PreInvocation.length > 0);
  const skillInstalled = existsSync(skillFile);
  const legacySkillInstalled = existsSync(legacySkillFile);
  return {
    hooksFile,
    skillFile,
    legacySkillFile,
    hookInstalled,
    hookEnabled,
    hasPreInvocation,
    skillInstalled,
    legacySkillInstalled,
    parseError: error,
  };
}

export function detectHookSurface(payload) {
  const hint = `${String(payload?.transcriptPath || '')} ${String(payload?.artifactDirectoryPath || '')}`.toLowerCase();
  if (/[\\/]antigravity-ide[\\/]/.test(hint)) return 'ide';
  if (/[\\/]antigravity-cli[\\/]/.test(hint)) return 'cli';
  if (/[\\/]antigravity[\\/]/.test(hint)) return 'desktop';
  return 'cli';
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function readActiveUpdateLock(home = homedir(), now = Date.now()) {
  const lockPath = join(clientConfigDir(home), 'update.lock');
  const lock = readJsonSafe(lockPath);
  if (!lock || typeof lock !== 'object') return null;
  const startedAt = Number(lock.startedAt) || 0;
  if (!startedAt || now - startedAt >= UPDATE_LOCK_TTL_MS) return null;
  if (lock.pid && !isPidAlive(lock.pid)) return null;
  return lock;
}

// Strict no-op for legacy PreInvocation hook invocations: zero model-context injection, never blocks.
export async function handlePreInvocation() {
  return {};
}

export function handleStop({ home = homedir(), executable = process.execPath, cliPath, spawnFn = spawn } = {}) {
  try {
    const { memberships } = readClientMemberships(home);
    if (!cliPath || !inspectAntigravityIntegration({ home }).hookEnabled) return {};

    const joined = memberships.filter((m) => m?.url && m?.token);
    for (const m of joined) {
      wakePendingSync({
        home,
        cfg: m,
        stateDir: resolveMembershipStateDir(home, m),
        membershipId: m.id,
        cliPath,
        executable,
        spawnFn,
        enqueue: true,
      });
    }

    // Wake each explicitly bound hosted board not already covered by a joined membership
    // (drain-pending syncs the matching hosted board's master quota in one shared request pass).
    const reg = readHostsRegistry({ home });
    const hasJoined = joined.length > 0;
    const dueUrls = [];
    for (const host of reg.hosts) {
      if (!host?.url || !host.adminKey) continue;
      if (joined.some((m) => sameBoardUrl(m.url, host.url))) continue;
      const resolved = resolveMasterConfigForBoard({ home, url: host.url, hosts: reg.hosts });
      if (!resolved.binding || !normalizeSha256Hex(resolved.binding.emailHash)) continue;
      const slotDir = reg.hosts.length === 1 && !hasJoined ? '' : resolveHostStateDir(home, host);
      if (!claimAutoSyncSlot({ home, stateDir: slotDir }).claimed) continue;
      let pinnedUrl = host.url;
      try {
        pinnedUrl = normalizeBaseUrl(host.url);
      } catch {
        continue;
      }
      if (!dueUrls.some((u) => sameBoardUrl(u, pinnedUrl))) dueUrls.push(pinnedUrl);
    }
    if (dueUrls.length > 0) {
      const nextEnv = withNodeEnvProxy(process.env);
      const child = spawnFn(
        executable,
        [cliPath, 'master', 'sync', ...dueUrls.flatMap((u) => ['--url', u]), '--quiet', '--after-turn'],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          ...(nextEnv !== process.env ? { env: nextEnv } : {}),
        },
      );
      child.on?.('error', () => {});
      child.unref();
    }
  } catch {
    // Always fail open so Stop hooks never disrupt the user's conversation.
  }
  return {};
}
