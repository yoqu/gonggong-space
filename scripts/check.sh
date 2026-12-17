#!/usr/bin/env bash
# Pre-push self-check: typecheck + lint, then only the tests named after the change (Jenkins runs whole packages, nightly everything).
# Usage: scripts/check.sh [--all] [--local] [base]   base defaults to origin/main; uncommitted and untracked files count.
# With a peer machine set up (scripts/peer-setup.sh), part of the suites runs there at the same time (--local: none);
# `--jobs <a,b>` is that half, run on the peer with the list of changed files in GG_CHECK_CHANGED.
# web/server run the changed test files and those whose name contains a changed file's name or its feature/module
# directory; the daemon filters by module. A change with no namesake test, or outside src, runs the whole suite.
set -euo pipefail
cd "$(dirname "$0")/.."

all=false local=false jobs=""
while [ $# -gt 0 ]; do
  case "$1" in
    --all) all=true ;;
    --local) local=true ;;
    --jobs) jobs="$2" && shift ;;
    *) break ;;
  esac
  shift
done
if [ -n "$jobs" ]; then
  changed="${GG_CHECK_CHANGED:-}"
else
  base="$(git merge-base HEAD "${1:-origin/main}")"
  changed="$( { git -c core.quotepath=false diff --name-only "$base"; git -c core.quotepath=false ls-files --others --exclude-standard; } | sort -u)"
fi

# The Jenkins pipeline copies this package mapping to choose what a push tests: change both together.
typecheck=true full_ts=false web=false desktop=false server=false protocol=false cargo=false tools=false vendor=false
while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in
    docs/* | *.md | e2e/* | videos/* | website/*) ;;
    vendor/open-artifact/*) vendor=true ;; # its own npm workspace: none of ours imports it
    apps/web/*) web=true desktop=true ;; # desktop imports web's src through @web
    apps/desktop/src-tauri/*) cargo=true ;;
    apps/desktop/*) desktop=true ;;
    apps/server/*) server=true ;;
    packages/protocol/src/web/* | packages/protocol/src/web.ts | packages/protocol/test/* | packages/protocol/src/*.test.ts \
      | packages/protocol/src/artifacts.ts | packages/protocol/src/artifact-versions.ts | packages/protocol/src/artifact-threads.ts \
      | packages/protocol/src/artifact-members.ts | packages/protocol/src/artifact-broker.ts | packages/protocol/src/design-systems.ts \
      | packages/protocol/src/works.ts | packages/protocol/src/market.ts | packages/protocol/src/feishu.ts | packages/protocol/src/feishu-errors.ts \
      | packages/protocol/src/schedules.ts | packages/protocol/src/webhooks.ts | packages/protocol/src/live-run.ts \
      | packages/protocol/src/notification-view.ts | packages/protocol/src/ui-blocks.ts | packages/protocol/src/styles.ts \
      | packages/protocol/src/mentions.ts | packages/protocol/src/i18n.ts | packages/protocol/src/i18n-en.ts | packages/protocol/src/translate.ts)
      full_ts=true web=true desktop=true server=true protocol=true ;;
    packages/protocol/*) all=true ;; # every side speaks the protocol, the daemon through its fixtures
    crates/* | Cargo.toml | Cargo.lock | rust-toolchain.toml | rustfmt.toml | .config/nextest.toml) cargo=true ;;
    tools/*.mjs) tools=true ;;
    tools/*) cargo=true ;; # the daemon's tests drive tools/mock-agent and tools/mcp-echo
    *) all=true ;; # lockfile, root config, scripts: no telling what they reach
  esac
done <<<"$changed"
$all && web=true desktop=true server=true protocol=true cargo=true tools=true

run() { echo "▶ $*"; "$@"; }

# Heavy steps (cargo, a whole vitest suite) queue across sessions and worktrees: run side by side on one machine they
# only push each other into swap. /tmp rather than $TMPDIR, which a bot's shell may point elsewhere.
# A larger machine allows more at once: GG_CHECK_SLOTS in its ~/.config/gonggong/peer.env.
lock="${GG_CHECK_LOCK:-/tmp/gonggong-check.lock}"
peer_env="${GG_PEER_ENV:-$HOME/.config/gonggong/peer.env}"
role="$(sed -n 's/^GG_ROLE=//p' "$peer_env" 2>/dev/null || true)"
slots="$(sed -n 's/^GG_CHECK_SLOTS=//p' "$peer_env" 2>/dev/null || true)"
# Cap vitest concurrency on the smaller machine so local and fallback runs do not push it into swap.
[ "$role" = light ] && export VITEST_MAX_WORKERS="${VITEST_MAX_WORKERS:-3}"
serial() {
  local i rc
  if command -v lockf >/dev/null; then
    for ((i = 2; i <= ${slots:-1}; i++)); do
      echo "▶ $*"
      rc=0
      lockf -k -t 0 "$lock.$i" "$@" || rc=$?
      [ "$rc" = 75 ] || return "$rc" # EX_TEMPFAIL: the slot is taken
    done
    lockf -s -t 0 "$lock" true || echo "⏳ another check holds $lock, waiting…"
    run lockf -k "$lock" "$@"
  elif command -v flock >/dev/null; then
    flock -n "$lock" true || echo "⏳ another check holds $lock, waiting…"
    run flock "$lock" "$@"
  else
    run "$@"
  fi
}

# Most test files boot the whole app, so the import graph would pick nearly all of them: match by name instead.
pick_tests() {
  local pkg=$1 f key keys picked="" hit index
  index="$(find "$pkg/src" "$pkg/test" \( -name '*.test.ts' -o -name '*.test.tsx' \) 2>/dev/null \
    | awk '{ n = $0; sub(/.*\//, "", n); n = tolower(n); gsub(/[-_]/, "", n); print n, $0 }')"
  for f in $(grep "^$pkg/" <<<"$changed"); do
    [ -f "$f" ] || continue
    case "$f" in
      *.test.ts | *.test.tsx) picked+="$f"$'\n'; continue ;;
      "$pkg"/src/*) ;;
      *) return ;; # test support, config, dependencies
    esac
    keys="$(sed -nE 's#.*/(modules|features)/([^/]+)/.*#\2#p' <<<"$f") $(basename "$f" | cut -d. -f1)"
    hit=""
    for key in $(tr 'A-Z' 'a-z' <<<"$keys" | tr -d '_-'); do
      case "$key" in index | types | utils | service | routes | schema | client | app | main) continue ;; esac
      [ ${#key} -gt 4 ] && key="${key%s}" # artifacts/ → artifactCanvas.test.tsx
      [ ${#key} -ge 4 ] && hit+="$(awk -v k="$key" 'index($1, k) { print $2 }' <<<"$index")"$'\n'
    done
    [ -n "$(tr -d '\n' <<<"$hit")" ] || return
    picked+="$hit"
  done
  grep -v '^$' <<<"$picked" | sort -u | sed "s#^$pkg/##"
}

vitest_suite() { # package dir, name
  local files
  if $all || $full_ts || ! files="$(pick_tests "$1")" || [ -z "$files" ]; then
    serial pnpm --filter "$2" test
  else
    # shellcheck disable=SC2086
    run pnpm --filter "$2" exec vitest run $files
  fi
}

# Daemon modules: src/<m>.rs, src/<m>/…, tests/it/<m>.rs; test names start with the module path.
rust_filters() {
  local f m out=""
  for f in $changed; do
    case "$f" in
      crates/gonggong/src/lib.rs | crates/gonggong/src/main.rs) return ;;
      crates/gonggong/src/* | crates/gonggong/tests/it/*.rs) ;;
      crates/* | Cargo.toml | Cargo.lock | rust-toolchain.toml | rustfmt.toml | apps/desktop/src-tauri/* | tools/*) return ;;
      *) continue ;;
    esac
    m="${f#crates/gonggong/src/}"
    m="${m#crates/gonggong/tests/it/}"
    m="${m%%/*}"
    m="${m%.rs}"
    [ "$m" = main ] && return
    out+="$m "
  done
  echo "$out"
}

# What cargo builds: the whole workspace when the change can reach the desktop app, else the daemon alone; changes
# confined to its modules build just the lib and tests/it (plus a changed standalone test), not every test binary.
cargo_targets() {
  local f t extra="" narrow=true
  $all && { echo --workspace; return; }
  for f in $changed; do
    case "$f" in
      tools/*.mjs) ;;
      crates/gonggong/src/lib.rs | crates/gonggong/src/main.rs) narrow=false ;;
      crates/gonggong/src/* | crates/gonggong/tests/it/*.rs) ;;
      crates/gonggong/tests/support/*) narrow=false ;;
      crates/gonggong/tests/*.rs)
        t="${f##*/}"
        extra+=" --test ${t%.rs}"
        ;;
      crates/gonggong/*) narrow=false ;;
      crates/* | Cargo.toml | Cargo.lock | rust-toolchain.toml | rustfmt.toml | apps/desktop/src-tauri/* | tools/*)
        echo --workspace
        return
        ;;
    esac
  done
  if $narrow; then echo "-p gonggong --lib --test it$extra"; else echo "-p gonggong"; fi
}

# Internal hosts and addresses stay out of the public repository; the patterns live in the git-ignored
# .internal-patterns (copied from the internal ops repository), so the list itself is not published either.
if [ -f .internal-patterns ]; then
  patterns="$(grep -v -e '^#' -e '^$' .internal-patterns)"
  # Upstream open-artifact sources and lockfile are skipped (they are not ours); PATCHES.md and the rest are scanned.
  if leaks="$(git grep --untracked -I -n -i -E -e "$(paste -sd'|' - <<<"$patterns")" -- . ':!.internal-patterns' \
    ':!vendor/open-artifact/packages' ':!vendor/open-artifact/package-lock.json')"; then
    echo "✗ internal addresses in the repository (move them to the internal ops repository):" >&2
    echo "$leaks" | cut -c1-200 >&2
    exit 1
  fi
fi
ensure_rust_toolchain() {
  [ -f rust-toolchain.toml ] || return 0
  local want cur dir
  want="$(sed -n 's/^[[:space:]]*channel[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' rust-toolchain.toml | head -n1)"
  [ -n "$want" ] || return 0
  cur="$(cargo --version 2>/dev/null || true)"
  case "$cur" in *" $want "*) return 0 ;; esac
  local candidates=()
  if [ -n "${GG_RUSTUP_BIN+x}" ]; then
    [ -n "$GG_RUSTUP_BIN" ] && candidates+=("$GG_RUSTUP_BIN")
  else
    candidates+=("$HOME/.cargo/bin" "/opt/homebrew/opt/rustup/bin" "/usr/local/opt/rustup/bin")
  fi
  for dir in "${candidates[@]}"; do
    if [ -x "$dir/cargo" ]; then
      cur="$("$dir/cargo" --version 2>/dev/null || true)"
      case "$cur" in
        *" $want "*) export PATH="$dir:$PATH"; return 0 ;;
      esac
    fi
  done
  echo "✗ cargo version mismatch: rust-toolchain.toml pins $want, got '${cur:-missing}' (put rustup's cargo ahead of Homebrew rust on PATH)" >&2
  return 1
}

run_job() {
  case "$1" in
    typecheck) run pnpm typecheck ;;
    tools) run node --test tools/*.test.mjs ;;
    vendor)
      [ -d vendor/open-artifact/node_modules ] || (cd vendor/open-artifact && run npm ci --no-audit --no-fund)
      (cd vendor/open-artifact && run npm run typecheck)
      (cd vendor/open-artifact && run npm test)
      ;;
    protocol) run pnpm --filter @gonggong/protocol test ;;
    desktop) run pnpm --filter @gonggong/desktop test ;;
    web) vitest_suite apps/web @gonggong/web ;;
    server) vitest_suite apps/server @gonggong/server ;;
    # Bot shells export provider config, git identity and proxies, which the daemon's tests must not see.
    cargo)
      ensure_rust_toolchain
      serial env -u CODEX_CONFIG -u MODEL_PROVIDER -u GG_PROVIDER_KEY \
        -u GIT_AUTHOR_NAME -u GIT_AUTHOR_EMAIL -u GIT_COMMITTER_NAME -u GIT_COMMITTER_EMAIL \
        -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy cargo test $(cargo_targets) \
        -- $($all || rust_filters)
      ;;
  esac
}
wanted_jobs() { local j; for j in "$@"; do if [ "${!j}" = true ]; then echo "$j"; fi; done; }

if [ -n "$jobs" ]; then
  for job in $(wanted_jobs ${jobs//,/ }); do run_job "$job"; done
  echo "✓ peer jobs passed"
  exit 0
fi

# The smaller machine hands over the heavy checks and suites; the larger one keeps everything local via GG_CHECK_SLOTS
# rather than pushing web tests back onto the smaller machine.
offload="" peer_pid=""
if ! $local; then
  case "$role" in
    light) offload="$(wanted_jobs typecheck web server cargo)" ;;
    heavy) offload="" ;;
  esac
fi
if [ -n "$offload" ]; then
  peer_log="$(mktemp)"
  echo "⇄ gg-peer runs: $(echo $offload)"
  # shellcheck disable=SC2046
  scripts/peer.sh env GG_CHECK_CHANGED="$changed" bash scripts/check.sh \
    $($all && echo --all) --jobs "$(echo $offload | tr ' ' ,)" >"$peer_log" 2>&1 &
  peer_pid=$!
  trap '[ -z "$peer_pid" ] || kill "$peer_pid" 2>/dev/null' EXIT
fi

run node scripts/check-size.mjs
[ -f tools/repo-hygiene.test.mjs ] && run node --test tools/repo-hygiene.test.mjs
grep -qx typecheck <<<"$offload" || run_job typecheck
run pnpm lint
for job in $(wanted_jobs tools vendor protocol desktop web server cargo); do
  grep -qx "$job" <<<"$offload" || run_job "$job"
done
if [ -n "$peer_pid" ]; then
  rc=0
  wait "$peer_pid" || rc=$?
  peer_pid=""
  sed 's/^/[gg-peer] /' "$peer_log"
  rm -f "$peer_log"
  if [ "$rc" = 75 ]; then
    echo "gg-peer unavailable: running its part here"
    for job in $offload; do run_job "$job"; done
  elif [ "$rc" != 0 ]; then
    echo "✗ gg-peer: $(echo $offload) failed" >&2
    exit "$rc"
  fi
fi
echo "✓ check passed"
