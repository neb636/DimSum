/** The name agents and task scripts type. */
export const DIMSUM_COMMAND = "dimsum";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * The `dimsum` command: a POSIX shell script around curl, so it needs no Node and nothing installed. Everything but
 * `task progress` and `task status` goes to the app over the session's channel (`DIMSUM_AGENT_CHANNEL`, with
 * `DIMSUM_AGENT_TOKEN`): the arguments NUL-separated, the answer printed as it streams, then the exit status and any
 * error message fetched by the call's job id. Those two only print the terminal sequences a task run reads (progress:
 * OSC 9;4 and the title; status: OSC 7501), so they work in any task run without a session.
 */
export function dimsumCommandScript(curl: string): string {
  return `#!/bin/sh
# DimSum's command for agent sessions and task runs. Run "dimsum help". Written by DimSum; changes are lost.
curl=${quote(curl)}

progress() {
  # Outside a DimSum task run there is nothing to report to.
  [ -n "$DIMSUM_TASK_RUN" ] || exit 0
  value=$1
  label=$2
  percent=
  case $value in
    done) printf '\\033]9;4;0;0\\007'; exit 0 ;;
    error) printf '\\033]9;4;2;100\\007'; exit 0 ;;
    *[!0-9/%]*|'') label=$*; value= ;;
    *%) percent=\${value%\\%} ;;
    */*)
      count=\${value%%/*}
      total=\${value#*/}
      case $count$total in *[!0-9]*|'') echo "dimsum: progress is <done>/<total>, <percent>%, done or error" >&2; exit 2 ;; esac
      if [ "$total" -gt 0 ]; then percent=$((count * 100 / total)); else percent=0; fi ;;
    *) echo "dimsum: progress is <done>/<total>, <percent>%, done or error" >&2; exit 2 ;;
  esac
  case $percent in *[!0-9]*) echo "dimsum: progress is <done>/<total>, <percent>%, done or error" >&2; exit 2 ;; esac
  if [ -n "$percent" ] && [ "$percent" -gt 100 ]; then percent=100; fi
  if [ -n "$label" ]; then printf '\\033]2;%s\\007' "$(printf '%s' "$label" | tr -d '\\000-\\037\\177' | cut -c 1-200)"; fi
  if [ -n "$percent" ]; then printf '\\033]9;4;1;%s\\007' "$percent"; else printf '\\033]9;4;3;0\\007'; fi
  exit 0
}

status() {
  [ -n "$DIMSUM_TASK_RUN" ] || exit 0
  state=$1
  case $state in
    working|blocked|done|error|idle|clear) ;;
    *) echo "dimsum: status is working, blocked, done, error, idle or clear, then a few words" >&2; exit 2 ;;
  esac
  shift
  message=$(printf '%s' "$*" | tr -d '\\000-\\037\\177' | cut -c 1-200)
  if [ -n "$message" ]; then
    printf '\\033]7501;state=%s:msg=%s\\033\\\\' "$state" "$(printf '%s' "$message" | base64 | tr -d '\\n')"
  else
    printf '\\033]7501;state=%s\\033\\\\' "$state"
  fi
  exit 0
}

if [ $# -eq 0 ]; then set -- help; fi
if [ "$1" = task ] && [ "$2" = progress ]; then shift 2; progress "$@"; fi
if [ "$1" = task ] && [ "$2" = status ]; then shift 2; status "$@"; fi

if [ -z "$DIMSUM_AGENT_CHANNEL" ] || [ -z "$DIMSUM_AGENT_TOKEN" ]; then
  echo "dimsum: this works only in an agent session DimSum started (and dimsum task progress in a task run)." >&2
  exit 2
fi

# A screen to try comes in on the standard input, and goes along as the last argument.
if [ "$1" = extension ] && [ "$2" = try ]; then
  for argument in "$@"; do
    if [ "$argument" = --stdin ]; then set -- "$@" "$(cat)"; break; fi
  done
fi

job=$(od -An -N16 -tx1 /dev/urandom | tr -dc '0-9a-f')
if [ -t 1 ]; then tty=1; else tty=0; fi
printf '%s\\0' "$@" | "$curl" -fsN --unix-socket "$DIMSUM_AGENT_CHANNEL" -H "Authorization: Bearer $DIMSUM_AGENT_TOKEN" \\
  -H "X-Dimsum-Job: $job" -H "X-Dimsum-Tty: $tty" -H 'Content-Type: application/octet-stream' --data-binary @- http://dimsum/cli
sent=$?
result=$("$curl" -fs -m 10 --unix-socket "$DIMSUM_AGENT_CHANNEL" -H "Authorization: Bearer $DIMSUM_AGENT_TOKEN" -H "X-Dimsum-Job: $job" http://dimsum/cli/exit)
if [ $sent -ne 0 ] || [ -z "$result" ]; then
  echo "dimsum: couldn't reach DimSum. Is the app still running?" >&2
  exit 2
fi
code=$(printf '%s\\n' "$result" | head -n 1)
message=$(printf '%s\\n' "$result" | tail -n +2)
if [ -n "$message" ]; then printf 'dimsum: %s\\n' "$message" >&2; fi
case $code in ''|*[!0-9]*) exit 1 ;; esac
exit "$code"
`;
}
