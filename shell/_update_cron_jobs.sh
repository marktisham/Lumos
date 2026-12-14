#!/bin/bash
# Point the Lumos Cloud Scheduler jobs at the current cron token.
#
# Usage: ./lumos cron update-jobs [--only JOB_NAME] [--yes]
#
# For every Cloud Scheduler job that calls Lumos's /cron endpoint, this:
#   - removes any auth=... token from the job's URL (URLs are written to request logs), and
#   - sends the cron token from the local secrets file in the X-Lumos-Cron-Token header instead.
#
# The token is never printed and never passed as a command-line argument: gcloud records its
# arguments in its own log files, so the jobs are updated through the Cloud Scheduler API with
# curl, with the token sent on stdin.

set -euo pipefail

: "${PROJECT_ID:?PROJECT_ID must be set}"
: "${REGION:?REGION must be set}"
: "${SECRETS_FILE:?SECRETS_FILE must be set}"

HEADER_NAME="X-Lumos-Cron-Token"
MIN_TOKEN_LENGTH=32

ONLY_JOB=""
ASSUME_YES=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --only) ONLY_JOB="${2:-}"; shift 2 ;;
    --yes) ASSUME_YES=1; shift ;;
    *) echo "Unknown option: $1" >&2; echo "Usage: ./lumos cron update-jobs [--only JOB_NAME] [--yes]" >&2; exit 2 ;;
  esac
done

for tool in gcloud jq curl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: $tool is required" >&2
    exit 1
  fi
done

if [ ! -f "$SECRETS_FILE" ]; then
  echo "ERROR: Secrets file not found: $SECRETS_FILE" >&2
  echo "Download it with: ./lumos secrets download" >&2
  exit 1
fi

CRON_TOKEN="$(jq -r '.LumosApp.auth.cronToken // empty' "$SECRETS_FILE")"
if [ "${#CRON_TOKEN}" -lt "$MIN_TOKEN_LENGTH" ]; then
  echo "ERROR: LumosApp.auth.cronToken in $SECRETS_FILE is missing or shorter than $MIN_TOKEN_LENGTH characters." >&2
  echo "Generate a new one (it is not printed) with:" >&2
  echo "  jq --arg t \"\$(openssl rand -hex 32)\" '.LumosApp.auth.cronToken = \$t' \"$SECRETS_FILE\" > \"$SECRETS_FILE.tmp\" && mv \"$SECRETS_FILE.tmp\" \"$SECRETS_FILE\"" >&2
  exit 1
fi
case "$CRON_TOKEN" in
  *[!A-Za-z0-9._~-]*)
    echo "ERROR: LumosApp.auth.cronToken may only contain letters, digits and . _ ~ -" >&2
    exit 1
    ;;
esac

# Remove the token from any text before it is shown
scrub() {
  local text="$1"
  printf '%s' "${text//$CRON_TOKEN/***}"
}

echo "Project: $PROJECT_ID"
echo "Region:  $REGION"
echo

JOBS_JSON="$(gcloud scheduler jobs list --location="$REGION" --project="$PROJECT_ID" --format=json)"

# The jobs that call Lumos's /cron endpoint, each with its URL minus any auth= parameter
PLAN="$(printf '%s' "$JOBS_JSON" | jq -c --arg only "$ONLY_JOB" '
  [ .[]
    | select(.httpTarget.uri? // "" | test("^https://[^/?#]+/cron([?#]|$)"))
    | (.name | split("/") | last) as $short
    | select($only == "" or $only == $short)
    | (.httpTarget.uri | capture("^(?<base>[^?#]*)(\\?(?<query>[^#]*))?(?<frag>#.*)?$")) as $u
    | (($u.query // "") | split("&") | map(select(length > 0 and (startswith("auth=") | not)))) as $params
    | {
        name: .name,
        short: $short,
        uri: ($u.base + (if ($params | length) > 0 then "?" + ($params | join("&")) else "" end) + ($u.frag // "")),
        op: ([$params[] | select(startswith("op=")) | ltrimstr("op=")] | first // "?"),
        hadUrlToken: (($u.query // "") | split("&") | any(startswith("auth="))),
        headers: ((.httpTarget.headers // {}) | with_entries(select((.key | ascii_downcase) != "user-agent" and (.key | ascii_downcase) != "x-lumos-cron-token")))
      }
  ]')"

COUNT="$(printf '%s' "$PLAN" | jq 'length')"
if [ "$COUNT" -eq 0 ]; then
  if [ -n "$ONLY_JOB" ]; then
    echo "No Lumos /cron job named $ONLY_JOB in $REGION." >&2
  else
    echo "No Cloud Scheduler jobs call Lumos's /cron endpoint in $REGION." >&2
  fi
  exit 1
fi

echo "These jobs will send the cron token in the $HEADER_NAME header:"
printf '%s' "$PLAN" | jq -r '.[] | "  \(.short)  (op=\(.op))\(if .hadUrlToken then "  - token removed from URL" else "" end)"'
echo

if [ "$ASSUME_YES" -ne 1 ]; then
  read -r -p "Update $COUNT job(s)? [y/N] " answer
  case "$answer" in
    [yY]|[yY][eE][sS]) ;;
    *) echo "Nothing changed."; exit 0 ;;
  esac
fi

ACCESS_TOKEN="$(gcloud auth print-access-token)"
failed=0

while IFS= read -r job; do
  name="$(printf '%s' "$job" | jq -r '.name')"
  short="$(printf '%s' "$job" | jq -r '.short')"

  # The request body is built with a placeholder, then the token is put in by the shell (printf is a
  # builtin), and the body is sent to curl on stdin. The token is never in any command's arguments.
  body="$(printf '%s' "$job" | jq -c --arg header "$HEADER_NAME" '{httpTarget: {uri: .uri, headers: (.headers + {($header): "__LUMOS_CRON_TOKEN__"})}}')"
  body="${body/__LUMOS_CRON_TOKEN__/$CRON_TOKEN}"

  response="$(
    printf '%s' "$body" | curl -sS -w '\n%{http_code}' -X PATCH \
      -H @<(printf 'Authorization: Bearer %s\nContent-Type: application/json\n' "$ACCESS_TOKEN") \
      --data-binary @- \
      "https://cloudscheduler.googleapis.com/v1/${name}?updateMask=httpTarget.uri,httpTarget.headers" 2>&1
  )" || true
  http_code="${response##*$'\n'}"
  response="${response%$'\n'*}"

  if [ "$http_code" = "200" ]; then
    echo "✓ $short updated"
  else
    echo "✗ $short was not updated (HTTP $http_code):" >&2
    scrub "$response" >&2
    echo >&2
    failed=1
  fi
done < <(printf '%s' "$PLAN" | jq -c '.[]')

unset CRON_TOKEN ACCESS_TOKEN body response

echo
if [ "$failed" -ne 0 ]; then
  echo "Some jobs were not updated. Fix the error above and run this again; it is safe to repeat." >&2
  exit 1
fi
echo "Done. To check a job now: gcloud scheduler jobs run JOB_NAME --location=$REGION --project=$PROJECT_ID"
