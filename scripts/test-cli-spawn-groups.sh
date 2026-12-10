#!/usr/bin/env bash
# test-cli-spawn-groups.sh [amux]: a worker's new worker starts in the
# creator's groups (never admin) through BOTH CLI create verbs, `register` and
# `exec`. exec used to write its own env file and skip the rule, so an
# orchestrator that started helpers with `amux exec` left them in no group
# (spawn-group-audit, 2026-12-10). Also pins that a re-exec keeps an existing
# worker's groups and description instead of truncating them (AMUX-3117).
set -uo pipefail
AM="${1:-$(cd "$(dirname "$0")/.." && pwd)/amux}"
AM="$(cd "$(dirname "$AM")" && pwd)/$(basename "$AM")"
H="$(mktemp -d "${TMPDIR:-/tmp}/csg.XXXXXX")"
trap 'cd /; rm -rf -- "${H:?}"' EXIT
S="$H/.amux/sessions"; mkdir -p "$S" "$H/w"
printf 'CC_NAME="boss"\nCC_TAGS="amux,admin,ops"\n' > "$S/boss.env"
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }
am() { env -u TMUX HOME="$H" CC_HOME="$H/.amux" AMUX_API="http://127.0.0.1:9" AMUX_SESSION="$1" bash "$AM" "${@:2}" >"$H/out" 2>&1; }
tags() { sed -n 's/^CC_TAGS="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$S/$1.env" 2>/dev/null | tail -1; }

# exec: the path that skipped the rule.
am boss exec kid --model sonnet --dir "$H/w" --dry-run || bad "exec exited non-zero: $(cat "$H/out")"
[ "$(tags kid)" = "amux,ops" ] && ok "exec: the new worker joins the creator's groups, never admin" \
  || bad "exec: kid's groups are '$(tags kid)', want amux,ops"
grep -q 'verdict=spawn_groups_inherited creator=boss worker=kid groups=amux,ops' "$H/out" \
  && ok "exec: logs verdict=spawn_groups_inherited" || bad "exec: no spawn_groups_inherited verdict: $(cat "$H/out")"
grep -q '^CC_SPAWNED_BY="boss"$' "$S/kid.env" && ok "exec: CC_SPAWNED_BY names the creator" || bad "exec: no CC_SPAWNED_BY"
grep -q '^CC_FLAGS="--model sonnet"$' "$S/kid.env" && ok "exec: claude flags are still stored" || bad "exec: CC_FLAGS lost"
grep -q 'kid in ' "$H/out" && ok "exec: still starts the worker (--dry-run reached cmd_start)" || bad "exec: cmd_start not reached: $(cat "$H/out")"

am boss exec solo --dir "$H/w" --no-inherit-groups --dry-run
[ -z "$(tags solo)" ] && ok "exec --no-inherit-groups: no groups" || bad "exec --no-inherit-groups: got '$(tags solo)'"

# A re-exec of an existing worker keeps what exec does not own.
printf 'CC_DESC="keep me"\n' >> "$S/kid.env"
am boss exec kid --model opus --dir "$H/w" --dry-run
[ "$(tags kid)" = "amux,ops" ] && grep -q '^CC_DESC="keep me"$' "$S/kid.env" && grep -q '^CC_FLAGS="--model opus"$' "$S/kid.env" \
  && ok "re-exec: groups and description kept, flags updated" || bad "re-exec wiped the env file: $(cat "$S/kid.env")"

# register: the path #519 covered, pinned here too.
am boss register reg --dir "$H/w"
[ "$(tags reg)" = "amux,ops" ] && ok "register: inherits the creator's groups" || bad "register: got '$(tags reg)'"

# The owner's off switch at global scope.
echo 'AMUX_SPAWN_INHERIT_GROUPS=0' > "$H/.amux/amux.env"
am boss exec off --dir "$H/w" --dry-run
[ -z "$(tags off)" ] && grep -q '^CC_SPAWNED_BY="boss"$' "$S/off.env" \
  && grep -q 'verdict=spawn_groups_inherit_off creator=boss worker=off' "$H/out" \
  && ok "AMUX_SPAWN_INHERIT_GROUPS=0: no groups, lineage still recorded" || bad "off switch ignored: $(cat "$S/off.env")"
exit $fail
