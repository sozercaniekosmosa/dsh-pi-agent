---
name: dsh-plugin-release
description: Update and release a DeepSeek Harness (DSH) plugin everywhere: README standards, version bump, tests, GitHub release, npm publish, awesome-dsh-plugin catalog PR, and local DSH profile sync. Use when a DSH plugin has changed and needs to be propagated/released across all channels.
metadata:
  short-description: Update and release a DSH plugin across all channels
---

# DSH Plugin Release

## Purpose

Safely take an updated DSH plugin from a dirty working tree to all distribution channels:

1. Source repository and README quality
2. Git commit, tag, and GitHub Release with tarball
3. npm publish (or a precise blocker report)
4. `awesome-dsh-plugin` marketplace card PR
5. Local DSH profile installations and build artifacts

This skill encodes pitfalls discovered while releasing `dsh-pi-agent`.

## When to use

- A DSH plugin was modified and the user says "update it everywhere".
- You need to publish a new version to GitHub, npm, and the plugin marketplace.
- You need to clean up or standardize a DSH plugin README.
- A DSH plugin is installed in several local profiles and must be synchronized.

## Workflow

### 1. Inspect everything first

- Read plugin `package.json`, `CHANGES.md`, current git status/log/tags/remotes.
- Identify every installation/copy before changing anything:
  - source repository
  - git clone used for packaging/releases (e.g. `.../DSH/_repo/<plugin>`)
  - active DSH profiles: check `~/.dsh/profiles/*/package.json` for the plugin dependency
  - local tarballs/cache (e.g. `~/.dsh/tools/<plugin>/`)
- Do not overwrite old unrelated experimental copies unless the user explicitly confirms.
- Check `npm view <package> version` and `npm whoami` before promising a release.

### 2. Prepare version and changelog

- Bump `version` in `package.json` and `package-lock.json` (root + `packages[""]`).
- Replace `## Unreleased` in `CHANGES.md` with the release version.
- Keep release artifacts reproducible: committed `dist/` must be rebuilt and committed if the plugin tracks it.

### 3. Enforce README standards

Apply the user's README rules:

- Put the version at the **very top**, immediately after the title:
  `**Версия: X.Y.Z**` / `**版本：X.Y.Z**` / `**Version: X.Y.Z**`.
- Put language links at the **very top** right after the title/version area:
  `**Русский** | [中文](README.zh.md) | [English](README.en.md)` — Russian is default; Chinese and English are links.
- Main `README.md`: concise, in order **Russian → Chinese → English**.
- Move long details into `DETAILS.md`, `DETAILS.zh.md`, `DETAILS.en.md` and link to them from README (use absolute GitHub URLs so links work on npm too).
- Add `DETAILS*.md` to `package.json` → `files`.
- Include screenshots in README (prefer absolute `raw.githubusercontent.com` URLs).
- Include explicit prerequisite instructions: the user must install the external tool/Pi CLI itself, with copy-paste commands and a `PATH`/`piPath` note.
- Use requested wording exactly when the user specifies it (e.g. `новый плагин агента`, not `новый пресет агента`).
- Check all three languages for awkward literal translations and calques. Replace phrases such as:
  - `каталог npm-глобалов` → `папка, куда npm устанавливает глобальные пакеты`
  - `контекстное окно ребёнка` → `контекст дочернего процесса`
  - `ведущий /name` → `команда /name в начале сообщения`
  - `скилы` → `навыки (skills)`
  - English `npm global directory` → `npm global bin directory`
- Prefer professional, neutral wording over literal calques.

### 4. Build, test, and verify package contents

Run the project tests/build (`npm test` or equivalent). Then inspect the packed tarball before publishing:

```bash
npm pack --pack-destination /tmp/pack-check
tar -tzf /tmp/pack-check/*.tgz | sort
```

Confirm READMEs, `DETAILS*`, `dist/`, assets, and manifest are included, and no accidental `.agents/` or embedded git repo is included.

Before committing, check `git status` carefully. Never commit an embedded repo directory such as accidental `.agents/` (mode `160000`). If it was staged, `git rm --cached .agents` and amend.

### 5. README preview approval gate (mandatory before publishing)

Before any publishing action (commit/push/tag, GitHub Release, npm publish, catalog PR, or updating live local installations), show the user the final result for approval:

1. Show the final `README.md` text (all language sections) and mention the localized `README.zh.md` / `README.en.md` files.
2. Show the screenshots that will appear in README: display/open the image files when the environment supports images, and/or provide their paths/preview links.
3. Ask for explicit approval (e.g. «согласовано?», «публиковать?»).
4. If the user requests changes, apply them and show the updated README + screenshots again.
5. **Do not start publishing until the user explicitly approves.**

Once approved, continue with GitHub/npm/catalog/profiles. If publishing pauses later for npm auth handoff, do not re-ask for README approval when resuming.

### 6. GitHub release

```bash
git add <intended files>
git commit -m "<clear message>"
git tag vX.Y.Z
git push origin main
git push origin vX.Y.Z
npm pack --pack-destination .
gh release create vX.Y.Z <package>-X.Y.Z.tgz \
  --repo <owner>/<repo> \
  --title "vX.Y.Z — <summary>" \
  --notes "<concise release notes>"
```

If a docs-only fix is made before npm publication, update the tag and re-upload the asset deliberately (`git tag -f`, `git push --force origin vX.Y.Z`, `gh release upload ... --clobber`). Avoid moving a tag after the package is already published.

### 7. npm publish — pause/resume handoff

Before publishing, check auth and whether the version already exists:

```bash
npm whoami
npm view <package>@<version> version
```

Attempt publish:

```bash
npm publish --access public
```

**If publish fails (`E401`/`E404`, invalid token, 2FA, etc.):**

1. **Do not roll back or restart previous steps.** Version bump, README, tests, commit, tag, and GitHub Release are already done; keep them.
2. Record the current checkpoint in your reply (and in a temp state file outside git if context may be lost): version, tarball path, completed stages, remaining stages.
3. Hand control to the user with exact commands:
   ```bash
   npm login
   npm publish --access public
   ```
4. Stop that turn and ask the user to confirm when publishing is done (e.g. "напишите, когда опубликуете").

**When the user replies that publication is done** ("опубликовал", "готово", "done", etc.):

1. **Do not restart the release process.**
2. Verify the real artifact first:
   ```bash
   npm view <package>@<version> version dist.tarball
   ```
   If the version is not visible yet, retry briefly (registry propagation can lag); do not redo earlier steps.
3. If verification fails, diagnose the actual state (wrong version, unpublished, wrong registry) and report it, still without repeating completed steps.
4. Once verified, continue from the next unfinished step (marketplace PR, then local profile sync), not from the beginning.

If auth is valid, publish and continue normally without pausing.

### 8. Marketplace catalog PR (`awesome-dsh-plugin`)

- Clone/fetch `awesome-dsh-plugin/awesome-dsh-plugin`.
- Create a branch from `origin/main`; do not reuse unrelated dirty branches.
- Edit only your own `data/plugins/<owner>__<repo>.yml`.
- Keep the description accurate, concise, single-line per language, ending with a period; match real features, not old duplicated text.
- Push to your fork and open a PR with `gh pr create`.
- The npm catalog package (`dsh-plugin-catalog`) is rebuilt/published automatically after merge; do not manually publish it.
- Report the PR URL and mention catalog update happens after merge.

### 9. Sync local DSH installations

After building the release tarball:

- Update the packaging clone (`DSH/_repo/<plugin>`): discard local sync junk safely (`git fetch`, `git reset --hard origin/main`, clean untracked except intended tarballs).
- Copy the new tarball into `~/.dsh/tools/<plugin>/`.
- For active profiles, replace `~/.dsh/profiles/<profile>/node_modules/<plugin>` by extracting the new tarball (`tar -xzf ... --strip-components=1`).
- Verify installed `package.json` versions and that new code markers exist.
- Do not update profile dependency specs to an unpublished npm version; keep manifests consistent or wait for npm publish.
- Remember DSH must be restarted to pick up module changes.

### 10. Final report

State clearly what was done and what is blocked or waiting on the user:

- README/screenshots approved by user (or report where waiting)
- Git commit/tag/release URL
- npm status (published version, or waiting for user after handoff — with checkpoint and remaining steps)
- Marketplace PR URL and auto-update note
- Local profiles/artifacts synced
- Any remaining manual steps (e.g. DSH restart, `npm login`, user confirmation)

When paused on npm, the final message must make the continuation point explicit: which steps are complete and which will run after the user confirms publication.

## Pitfalls

- `npm pack` only includes `README*` automatically; explicitly add `DETAILS*` to `files`.
- Relative README links may break on npm; use GitHub raw/blob URLs for images/details when visible on npm.
- npm auth tokens can silently expire: verify with `npm whoami`.
- On npm failure, hand off and keep a checkpoint; do not restart the release after the user publishes. Verify with `npm view <package>@<version>` and resume from the next unfinished step.
- DSH profiles use pnpm hoisted layouts and release-age delays; direct tarball extraction is fine for local sync, but manifests/lockfiles need a real registry release before `pnpm install`.
- Existing profile manifests may pin npm versions or GitHub commits; update them only when the corresponding artifact exists.
- Keep `CHANGES.md` and README wording consistent across languages.

## Reference

See `references/commands.md` for copy-paste command templates.
