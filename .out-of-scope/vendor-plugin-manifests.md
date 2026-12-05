# Out of Scope: Vendor Plugin Manifests and Sidecars

This repository does **not** ship `.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`, `.cursor-plugin/`, `.github/plugin/`, `gemini-extension.json`, root `plugin.json`, or `agents/openai.yaml` sidecars. All 7 listed manifest paths (plus `agents/openai.yaml`) are enforced as blocking errors in `skill-doctor --mode repo`.

## Why

1. **Cross-harness conflicts:** Root `plugin.json` breaks Codex plugin hooks, multi-tool sibling files trigger `agy plugin validate --strict` warnings, vendor plugin `agents/` surfaces have repeatedly introduced harness-specific bugs (e.g., historical Antigravity CLI 4x quota billing in `antigravity-cli#1890`, resolved Nov 2026), and `agents/openai.yaml` fails open on YAML syntax errors in Codex.
2. **Drift without value (and explicit policy boundary for open `plugin.json`):** Maintaining multiple proprietary vendor schemas duplicates metadata that `skills/<name>/SKILL.md` + `skills.sh.json` + `npx skills add` already distributes cleanly across 70+ harnesses. Root `plugin.json` is the open **Agent Plugins Spec `1.0.0`** format rather than a proprietary vendor schema, but it is excluded by repository policy today due to the Codex hook and `agy plugin validate --strict` conflicts above; adopting it in the future would require a new ADR.
3. **Audit without lock-in:** `skill-doctor --mode catalog` still inspects third-party installed `agents/openai.yaml` files fail-closed and reports invocation drift, without polluting our own authored skills.
