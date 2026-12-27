# Command templates

Use `PLUGIN`, `PKG`, `OWNER`, `REPO`, `VERSION` as placeholders.

## Release prep

```bash
cd <plugin-repo>
git status --short
npm test   # MANDATORY GATE: build + full suite must be green (0 fail) before anything below.
           # Red suite = stop: no pack/commit/tag/publish/profile sync, no skipping tests.
# Regression tests for the mode-switch incident — run explicitly after any
# change to src/mode.ts or src/pi-agent.ts (npm test already includes them,
# but name them so a changed test script cannot silently drop them):
node --test test/mode-switch.test.mjs test/pi-agent-resume-turn.test.mjs test/interrupted-tool-result.test.mjs
npm pack --pack-destination /tmp/pack-check
tar -tzf /tmp/pack-check/${PKG}-${VERSION}.tgz | sort
```

Re-run `npm test` after the final committed `dist/` rebuild — the tests import
`dist/`, so a result from before the rebuild does not cover the shipped code.

## README preview approval gate

Before any publishing command:

1. Show the final `README.md` text and note `README-zh.md` / `README-en.md`.
2. Show the screenshots (render/open images if supported, plus paths/links).
3. Wait for explicit user approval. If changes are requested, edit and re-show.
4. Only after approval proceed to GitHub/npm/catalog/profile steps.

## GitHub

```bash
git add -A
git status --short          # verify no .agents embedded repo or junk
git commit -m "Release ${PKG} ${VERSION}"
git tag v${VERSION}
git push origin main
git push origin v${VERSION}

cp /tmp/pack-check/${PKG}-${VERSION}.tgz .
gh release create v${VERSION} ./${PKG}-${VERSION}.tgz \
  --repo ${OWNER}/${REPO} \
  --title "v${VERSION} — <summary>" \
  --notes "<release notes>"
```

## npm pause/resume

```bash
npm whoami
npm view ${PKG}@${VERSION} version
npm publish --access public
# On E401/E404: stop here, keep the existing git commit/tag/release,
# give the user `npm login` + `npm publish --access public`, and wait for confirmation.
```

After the user confirms publication, verify and resume from the next unfinished step:

```bash
npm view ${PKG}@${VERSION} version dist.tarball
# If not visible yet, retry briefly (registry lag). Do not redo earlier steps.
# Then continue with the marketplace PR and local profile sync below.
```

## Marketplace PR

```bash
cd <awesome-dsh-plugin-clone>
git status --short
git fetch origin
git checkout -B update-${REPO}-${VERSION} origin/main

# edit only data/plugins/${OWNER}__${REPO}.yml

git add data/plugins/${OWNER}__${REPO}.yml
git commit -m "Update ${OWNER}/${REPO} card for ${VERSION}"
git push fork update-${REPO}-${VERSION}

gh pr create --repo awesome-dsh-plugin/awesome-dsh-plugin \
  --base main --head ${OWNER}:update-${REPO}-${VERSION} \
  --title "Update ${OWNER}/${REPO} card (${VERSION})" \
  --body "Update the plugin card for ${VERSION}. Release: https://github.com/${OWNER}/${REPO}/releases/tag/v${VERSION}"
```

## Local profile sync

```bash
TGZ=/path/to/${PKG}-${VERSION}.tgz
for profile in desktop webfull markettest; do
  dest="$HOME/.dsh/profiles/$profile/node_modules/${PKG}"
  if [ -d "$dest" ]; then
    rm -rf "$dest"
    mkdir -p "$dest"
    tar -xzf "$TGZ" -C "$dest" --strip-components=1
  fi
done

# Packaging clone refresh
cd <packaging-clone>
git fetch origin
git reset --hard origin/main
git clean -fd -e '*.tgz'
cp "$TGZ" .
```
