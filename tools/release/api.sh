#!/bin/sh
# Curl helpers for the Beetle Lab HTTP API with the automation token (decision 059).
#
#   BEETLE_ORIGIN       the origin the app is opened on (default http://127.0.0.1:4567)
#   BEETLE_TOKEN_FILE   a private file (no group or other access) holding one line:
#                       Authorization: Bearer <token>
#
#   api.sh get PATH                     GET; prints the body
#   api.sh post PATH BODY_FILE          POST a JSON file (- reads standard input); prints the body
#   api.sh wait-run RUN_PATH [SECONDS]  polls GET RUN_PATH every 2 s until the run ends (default 600 s)
#   api.sh download PATH OUT SHA256     writes a new file OUT and checks its SHA-256
#
# The token never appears in a command line, an address or the output. A reply of 400 or more
# prints its body to standard error and exits 22; a run still going at the deadline exits 75.
set -eu

origin=${BEETLE_ORIGIN:-http://127.0.0.1:4567}
token_file=${BEETLE_TOKEN_FILE:-}

fail() { printf 'api.sh: %s\n' "$1" >&2; exit "${2:-2}"; }
case "$origin" in http://* | https://*) ;; *) fail 'BEETLE_ORIGIN must be an http(s) origin' ;; esac
case "$origin" in */) origin=${origin%/} ;; esac
[ -n "$token_file" ] || fail 'BEETLE_TOKEN_FILE is required'
[ -f "$token_file" ] && [ ! -L "$token_file" ] || fail 'BEETLE_TOKEN_FILE must be a regular file'
[ -z "$(find "$token_file" -prune \( -perm -040 -o -perm -004 -o -perm -020 -o -perm -002 \))" ] ||
  fail 'BEETLE_TOKEN_FILE must not be readable or writable by group or others (chmod 600)'
grep -Eq '^Authorization: Bearer [A-Za-z0-9_-]{43}$' "$token_file" || fail 'BEETLE_TOKEN_FILE must hold one Authorization: Bearer line'

route() {
  case "$1" in /api/v2/*) ;; *) fail 'PATH must start with /api/v2/' ;; esac
  case "$1" in *[!A-Za-z0-9/?=\&._~%-]*) fail 'PATH has characters outside a plain route and query' ;; esac
}
body=$(mktemp "${TMPDIR:-/tmp}/beetle-api.XXXXXX")
trap 'rm -f "$body"' EXIT INT TERM

# One request; the reply body goes to $body, the status to standard output.
request() {
  method=$1 path=$2
  shift 2
  curl -sS --proto '=http,https' --max-redirs 0 --connect-timeout 5 --max-time 60 \
    -H @"$token_file" -X "$method" -o "$body" -w '%{http_code}' "$@" "$origin$path"
}
reply() {
  status=$1
  if [ "$status" -ge 400 ] 2>/dev/null || [ "$status" = 000 ]; then
    printf 'HTTP %s ' "$status" >&2
    cat "$body" >&2
    printf '\n' >&2
    exit 22
  fi
  cat "$body"
}
state() { grep -o '"state":"[a-z_]*"' "$body" | head -n 1 | cut -d'"' -f4; }

command=${1:-}
[ $# -gt 0 ] && shift
case "$command" in
  get)
    [ $# -eq 1 ] || fail 'usage: api.sh get PATH'
    route "$1"
    reply "$(request GET "$1")"
    ;;
  post)
    [ $# -eq 2 ] || fail 'usage: api.sh post PATH BODY_FILE'
    route "$1"
    [ "$2" = - ] || [ -f "$2" ] || fail 'BODY_FILE must be a file or -'
    reply "$(request POST "$1" -H 'Content-Type: application/json' --data-binary @"$2")"
    ;;
  wait-run)
    [ $# -ge 1 ] && [ $# -le 2 ] || fail 'usage: api.sh wait-run RUN_PATH [SECONDS]'
    route "$1"
    seconds=${2:-600}
    case "$seconds" in '' | *[!0-9]*) fail 'SECONDS must be a whole number' ;; esac
    deadline=$(($(date +%s) + seconds))
    while :; do
      status=$(request GET "$1")
      [ "$status" -lt 400 ] 2>/dev/null || reply "$status"
      case "$(state)" in finished | cancelled | errored) cat "$body"; exit 0 ;; esac
      [ "$(date +%s)" -lt "$deadline" ] || { cat "$body"; exit 75; }
      sleep 2
    done
    ;;
  download)
    [ $# -eq 3 ] || fail 'usage: api.sh download PATH OUT SHA256'
    route "$1"
    printf '%s' "$3" | grep -Eq '^[0-9a-f]{64}$' || fail 'SHA256 must be 64 lowercase hex digits'
    [ ! -e "$2" ] || fail 'OUT already exists'
    status=$(request GET "$1")
    [ "$status" -lt 400 ] 2>/dev/null || reply "$status"
    actual=$( (sha256sum "$body" 2>/dev/null || shasum -a 256 "$body") | cut -d' ' -f1)
    [ "$actual" = "$3" ] || fail 'downloaded bytes do not match SHA256' 1
    cp "$body" "$2"
    ;;
  *) fail 'usage: api.sh get|post|wait-run|download ...' ;;
esac
