# @b1anyu/agy-family

**零模型上下文注入、纯透明用量记录的 Google One AI Pro / Ultra（Antigravity）家庭组看板。**

Forked & refactored from [`xy-tuoren/agy-family`](https://github.com/xy-tuoren/agy-family) (`v0.7.25`) — 聚焦透明用量记录、官方双池余量监测与 BYOK 分离统计。

**简体中文** · [English](./README.en.md)

---

## 核心原则与特性

- **零模型上下文注入（红线）**：
  - 绝不写入 `~/.gemini/config/skills/family/SKILL.md`，绝不注册 `PreInvocation` 钩子，绝不拦截 prompt 或使用 `injectSteps`。
  - 绝不修改 `~/.gemini/antigravity-cli/settings.json` 中的 `statusLine`；运行 `agy-family join` / `agy-family hook on` / `agy-family update` 时会自动清理上游遗留的 `SKILL.md`、`PreInvocation` 钩子与受管 `statusLine` 注入并还原用户原有状态栏。
  - 仅注册极简 `Stop` 后台同步钩子（对话结束后只读扫描本地 SQLite 数值元数据并异步上报，返回 `{}`）；也可使用 `--no-hook` 配合 `agy-family sync --watch` 或定时 `agy-family sync --quiet`。
- **纯透明用量记录（去限额管控心智）**：
  - 不强迫分配 `--quota` 份额、不标红超额、不锁定成员客户端、不触发 `lock.bypassed` 告警。
  - 清晰展示各成员实际用量（Tokens / 轮次 / 缓存命中 / 参考金额 / 组内占比）、7 天与 24 小时趋势、多设备同步状态，以及 Google 官方 **Gemini / Claude 5h & 周双池真实剩余百分比**与重置倒计时。
  - 官方双池额度通过未修改的官方 `agy` 二进制只读采集（不修改 `settings.json`）。
- **BYOK 步级精准分离**：
  - 针对同一对话 `.db` 中混用 Google OAuth 与 BYOK API Key（`GEMINI_API_KEY` + `agy --settings '{"modelProvider":"gemini"}'`）的场景，通过 `steps.metadata.f[9].8`（`responseId` vs `sessionID`）进行步级零 PII 判定，并支持 BYOK 模型枚举（`1467` / `1468` -> `Gemini 4 Neon`）。
  - BYOK 用量独立标记为 `source: "byok"`：**严格排除在 Google 家庭组周池订阅核算与周快照之外**，同时在看板支持 `全部` / `订阅` / `桌面 IDE` / `CLI` / `BYOK` 一键切换查看；也支持 `agy-family sync --exclude-byok` 本地排除上传。
- **零隐私泄露 & 零依赖**：
  - 仅依赖 Node.js `>= 22.13` 内置 `node:sqlite`，绝不上传 Prompt、代码、文件路径或 Google 凭据，随时可运行 `agy-family audit` 核对原始 JSON。
  - 兼容现有 SQLite / D1 Schema（零破坏性迁移，平滑就地升级）。

---

## 快速上手（Node.js >= 22.13）

### 1. 部署服务端（Docker / VPS）

```bash
# 一键脚本部署（默认监听 127.0.0.1:8787，配合 Nginx / Caddy 反代）
curl -fsSL https://raw.githubusercontent.com/B1anYu/agy-family/main/scripts/docker-deploy.sh | bash
```

或使用 `docker-compose.yml`（镜像 `ghcr.io/b1anyu/agy-family:latest`）：

```bash
git clone https://github.com/B1anYu/agy-family.git && cd agy-family
cp .env.example .env
# 在 .env 中设置 AGY_FAMILY_ADMIN_KEY（及可选 BOARD_VIEW_KEY / PUBLIC_BASE_URL / TRUST_PROXY=1）
docker compose up -d
```

也支持 Cloudflare Workers + D1 部署：`npm i -g @b1anyu/agy-family && agy-family deploy`。

### 2. 成员端接入（Windows / WSL / macOS / Linux）

```bash
npm i -g @b1anyu/agy-family && agy-family join "agyfam://join?d=..."
```

或通过安装脚本直接从 GitHub 安装：

```bash
curl -fsSL https://raw.githubusercontent.com/B1anYu/agy-family/main/scripts/install.sh | bash -s -- "agyfam://join?d=..."
```

### 3. 常用 CLI 命令

```bash
agy-family status [--period today|7d|cycle|30d]   # 查看成员用量与官方双池余量
agy-family open                                   # 免密打开网页看板
agy-family sync [--refresh-quota] [--exclude-byok] # 手动同步用量与官方额度
agy-family ls                                     # 查看本机管理与加入的家庭组
agy-family doctor                                 # 诊断运行环境、Stop 钩子及零注入状态
agy-family hook [on|off|status]                   # 管理 Stop 后台同步钩子并清理旧注入
agy-family update [--server]                      # 升级 @b1anyu/agy-family 并刷新钩子
agy-family audit                                  # 查看最近一次上传的脱敏 JSON
agy-family invite "<Name>" --email "<gmail>"      # 生成成员专属接入命令
```

---

## License

MIT
