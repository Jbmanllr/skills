# Out of Scope: Vendor Plugin Manifests and Sidecars

This repository does **not** ship `.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`, `.cursor-plugin/`, `.github/plugin/`, `gemini-extension.json`, root `plugin.json`, or `agents/openai.yaml` sidecars.

## Why

1. **Cross-harness conflicts:** Root `plugin.json` breaks Codex plugin hooks, multi-tool sibling files trigger `agy plugin validate --strict` warnings, plugin `agents/` definitions incur 4x quota billing in Antigravity CLI, and `agents/openai.yaml` fails open on YAML syntax errors in Codex.
2. **Drift without value:** Maintaining multiple proprietary schemas duplicates metadata that `skills/<name>/SKILL.md` + `skills.sh.json` + `npx skills add` already distributes cleanly across 70+ harnesses.
3. **Audit without lock-in:** `skill-doctor --mode catalog` still inspects third-party installed `agents/openai.yaml` files fail-closed and reports invocation drift, without polluting our own authored skills.
