# @b1anyu/agy-family

**Zero-context-injection, pure transparent usage dashboard for Google One AI Pro / Ultra (Antigravity) family groups.**

Forked & refactored from [`xy-tuoren/agy-family`](https://github.com/xy-tuoren/agy-family) (`v0.7.25`).

[简体中文](./README.md) · **English**

---

## Key Guarantees

- **Zero Model-Context Injection**:
  - Never creates `~/.gemini/config/skills/family/SKILL.md`, never registers `PreInvocation` hooks, never intercepts prompts or injects steps.
  - Never modifies `~/.gemini/antigravity-cli/settings.json` `statusLine`, and automatically purges/restores any upstream `SKILL.md`, `PreInvocation`, or managed `statusLine` leftovers on `join` / `hook on` / `update`.
  - Uses only a minimal `Stop` hook (spawns a detached read-only SQLite numeric sync worker and returns `{}`), or run `--no-hook` with `agy-family sync --watch` / cron.
- **Pure Transparent Usage Tracking**:
  - Removes forced `--quota` allocation, red over-quota flags, `auto-lock` client blocking, and `lock.bypassed` alerts.
  - Shows actual member usage (tokens, steps, cache hit rate, ref USD, share %), trends, multi-device status, and official Google **Gemini / Claude 5h & weekly remaining %** via the unmodified official `agy` binary.
- **Step-Level BYOK Separation**:
  - Distinguishes BYOK API-key turns (`f[9].8` `responseId` without `sessionID`) from official Google OAuth turns at the individual step level, even inside mixed conversation `.db` files, and maps BYOK Gemini 4 Neon enums (`1467` / `1468`).
  - Tags BYOK turns as `source: "byok"`, strictly excluding them from Google Family subscription pool math and weekly pool snapshots while letting you view `All` / `Sub` / `IDE` / `CLI` / `BYOK` on the dashboard (or skip locally with `agy-family sync --exclude-byok`).
- **Zero Dependencies & Non-Destructive DB Upgrade**:
  - Built on Node.js `>= 22.13` built-in `node:sqlite`. Fully compatible with existing SQLite / D1 databases (`2026-12-21.1`).

---

## Quick Start (Node.js >= 22.13)

```bash
# Install CLI & join a family board
npm i -g @b1anyu/agy-family && agy-family join "agyfam://join?d=..."

# Docker self-hosting (image: ghcr.io/b1anyu/agy-family:latest)
curl -fsSL https://raw.githubusercontent.com/B1anYu/agy-family/main/scripts/docker-deploy.sh | bash
```

## License

MIT
