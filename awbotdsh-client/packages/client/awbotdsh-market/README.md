# AWBotDSH Market

English | [中文](README.zh.md)

`@aipdd/dsh-awbotdsh-market`

## Summary

Plugin and skill market for AWBotDSH: searches and installs DSH plugins from the bundled catalog, the release index and GitHub releases, installs SkillHub skills, and exposes the market, MCP Hub and app center in the Client.

## Market data sources

The Plugins page merges three sources into one list, in this priority order:

1. **GitHub releases** (`githubReleasesUrl`, default `https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases`): read from the GitHub releases API (`githubApiUrl`), falling back to the release index at `<githubReleasesUrl>/latest/download/plugins-index.json`. Release assets named `<package>-<version>.tgz` become entries whose spec is `<release download URL>/<asset>`; an already published `plugins-index.json` payload is accepted as-is.
2. **Remote catalog** (`catalogUrl`): `plugins-index.json` or a full `catalog.json` published with the releases.
3. **Bundled catalog**: the `catalog.json` shipped in this package.

A plugin present in several sources keeps one row, and the higher-priority source wins even when its version is lower: GitHub releases replace a catalog row, and a remote catalog row replaces the bundled row only when its version is newer. Rows keep the source priority order first and their catalog order second, so repeated loads never reshuffle the list.

**Tolerance.** GitHub is often unreachable. A failed or timed-out GitHub read never blocks the page: the bundled and remote catalogs render immediately, the GitHub error is reported as one quiet line, and the Host retries GitHub in the background with exponential backoff (`10s·2^n`, capped by `githubRetryMinutes`). Once GitHub answers, the list is merged again with GitHub entries first.

**Caching.** Each source caches its normalized entries under `$DSH_HOME/awbotdsh-market/` (`catalog-cache.json`, `github-catalog-cache.json`); a failed refresh falls back to the cached copy, and concurrent reads share one request.

**Loading.** While the first answer is pending the panel shows a skeleton grid: six card placeholders in the same three-column grid and of the same size as real cards, built from the existing `adm-*` classes and CSS variables. Catalog rows that arrive first render immediately, and GitHub rows are prepended when they arrive.

## Skill installation

Installing a SkillHub skill downloads its zip and installs it into `$DSH_HOME/skills/<slug>`. A safety scan reads `SKILL.md` for high-risk patterns (recursive deletion, download-and-execute, reverse shell, cloud metadata address, hardcoded private keys, disk destruction) and reports every match as a `warnings` entry in the install result. **A match never blocks installation**: the skill is installed as usual and the Client shows the matched rule names in the detail dialog and the status line, so a normal `rm -rf "$TMPDIR"` cleanup line does not make a skill uninstallable. The same scan runs when importing a local zip or Markdown skill.

## Configuration

Namespace `awbotdsh-market`:

| Key | Default | Meaning |
|---|---|---|
| `apiBase` | `https://api.skillhub.cn` | SkillHub API base |
| `webBase` | `https://skillhub.cn` | SkillHub site |
| `skillsDir` | `$DSH_HOME/skills` | Skill install directory |
| `profile` | `desktop` | Target profile for plugin installs |
| `timeoutMs` | `20000` | Upstream request timeout |
| `userAgent` | `AWBotDSH-Market/0.1` | Request user agent |
| `catalogUrl` | Release `plugins-index.json` | Remote catalog URL |
| `catalogCacheMinutes` | `30` | Remote catalog cache TTL |
| `catalogAllowedSpecs` | Release download prefix | Comma-separated trusted spec prefixes |
| `githubReleasesUrl` | `https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases` | Highest-priority source |
| `githubApiUrl` | GitHub releases API for that repository | API address tried before the release index |
| `githubCacheMinutes` | `30` | GitHub catalog cache TTL |
| `githubRetryMinutes` | `5` | Longest background retry interval after a failure |

## Model Experience

### Market tool results

#### What the model sees

The market tools return plugin and skill rows `{ name, version, description, tags, spec, installed }`. The GitHub catalog adds no model-visible field beyond the entries it contributes to those rows.

#### Token effect

Only when the agent calls a market tool: the request grows by that tool's result. The plugin adds nothing to ordinary requests.

#### KV Cache effect

Does not invalidate reuse: the plugin appends tool results and never rewrites earlier request tokens.

## Known Limitations and Deferred Work

- The GitHub releases API is rate-limited without a token; the plugin relies on the fallback index and the retry backoff rather than authenticating.
- Description and tags for GitHub-only entries stay empty until the release index carries them.
- The Plugins page loads in two requests (`plugins.searchLocal`, then `plugins.search`); the skeleton disappears once the first answer arrives.
