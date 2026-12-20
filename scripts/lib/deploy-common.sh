#!/usr/bin/env bash
set -euo pipefail

DEPLOY_COMMON_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$DEPLOY_COMMON_DIR/../.." && pwd)"
DEPLOY_CONFIG_FILE="${DEPLOY_CONFIG_FILE:-$REPO_ROOT/scripts/deploy.config}"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

load_deploy_config() {
  local config_path="${1:-$DEPLOY_CONFIG_FILE}"
  if [[ ! -f "$config_path" ]]; then
    fail "Deploy config not found: $config_path. Copy scripts/deploy.config.example to scripts/deploy.config."
  fi
  set -a
  # shellcheck disable=SC1090
  source "$config_path"
  set +a
}

require_vars() {
  local missing=()
  local name
  for name in "$@"; do
    if [[ -z "${!name:-}" ]]; then
      missing+=("$name")
    fi
  done
  if [[ "${#missing[@]}" -gt 0 ]]; then
    fail "Missing required deploy config values: ${missing[*]}"
  fi
}

ensure_gcloud_project_id() {
  if [[ -n "${GCLOUD_PROJECT_ID:-}" ]]; then return 0; fi
  GCLOUD_PROJECT_ID="$(gcloud config get-value project 2>/dev/null || true)"
  [[ -n "$GCLOUD_PROJECT_ID" && "$GCLOUD_PROJECT_ID" != "(unset)" ]] || fail "GCLOUD_PROJECT_ID is not set and gcloud has no active project."
  export GCLOUD_PROJECT_ID
}

cloud_run_secret_pairs() {
  local secrets_file="${SECRETS_FILE:-$REPO_ROOT/server/.secrets}"
  [[ -f "$secrets_file" ]] || return 0
  awk '
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*$/ { next }
    {
      line=$0
      sub(/^[[:space:]]*export[[:space:]]+/, "", line)
      if (line !~ /^[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=/) next
      split(line, parts, "=")
      key=parts[1]
      gsub(/[[:space:]]/, "", key)
      if (key == "GCLOUD_PROJECT" || key == "GOOGLE_CLOUD_PROJECT" || key == "GCLOUD_PROJECT_ID" || key == "GCLOUD_PROJECT_NUMBER" || key == "DEPLOYER_SERVICE_ACCOUNT_EMAIL" || key == "RUNTIME_SERVICE_ACCOUNT_EMAIL" || key == "CLOUD_BUILD_SERVICE_ACCOUNT_EMAIL" || key == "GOOGLE_APPLICATION_CREDENTIALS") next
      value=substr(line, index(line, "=")+1)
      sub(/^[[:space:]]+/, "", value)
      sub(/[[:space:]]+$/, "", value)
      if (value ~ /^".*"$/ || value ~ /^'"'"'.*'"'"'$/) value=substr(value, 2, length(value)-2)
      if (value == "") value=key ":latest"
      else if (value !~ /:/) value=value ":latest"
      print key "=" value
    }
  ' "$secrets_file"
}

cloud_run_secret_arg() {
  local pairs=()
  mapfile -t pairs < <(cloud_run_secret_pairs)
  [[ "${#pairs[@]}" -gt 0 ]] || fail "Cloud Run deploy requires an AUTH_SECRET Secret Manager mapping. Add AUTH_SECRET to server/.secrets (for example, AUTH_SECRET=AUTH_SECRET:latest)."
  local has_auth=0 pair delimiter joined
  for pair in "${pairs[@]}"; do
    [[ "$pair" == AUTH_SECRET=* ]] && has_auth=1
  done
  [[ "$has_auth" == "1" ]] || fail "Cloud Run deploy requires an AUTH_SECRET Secret Manager mapping. Add AUTH_SECRET to server/.secrets (for example, AUTH_SECRET=AUTH_SECRET:latest)."
  joined="${pairs[*]}"
  for delimiter in '@' '~' '#' '|' '!'; do
    [[ "$joined" != *"$delimiter"* ]] && printf '^%s^%s' "$delimiter" "$(IFS="$delimiter"; echo "${pairs[*]}")" && return
  done
  delimiter="$(node -e 'process.stdout.write(require("crypto").randomBytes(8).toString("hex"))')"
  printf '^%s^%s' "$delimiter" "$(IFS="$delimiter"; echo "${pairs[*]}")"
}

# Submits a Cloud Build and waits for it via `builds describe` polling
# instead of `gcloud builds submit`'s own blocking wait, which tails Cloud
# Logging to detect completion and hard-fails ("This tool can only stream
# logs if you are Viewer/Owner...") for service accounts that can write
# build logs (cloudbuild.builds.editor/builder) but can't read them back
# (no logging.viewer) -- true for this repo's CI deployer account. Polling
# `builds describe` instead uses the Cloud Build API's own `builds.get`,
# which that role already grants, so it works regardless of Logging
# permissions and still fails loudly on a real build failure.
submit_cloud_build() {
  local source_dir="$1"
  local image_tag="$2"
  local build_id status
  build_id="$(gcloud builds submit "$source_dir" --tag "$image_tag" --async --format='value(id)')" \
    || fail "Failed to enqueue Cloud Build for $image_tag"
  echo "Submitted Cloud Build $build_id for $image_tag; polling for completion..." >&2
  while true; do
    status="$(gcloud builds describe "$build_id" --format='value(status)')" \
      || fail "Failed to poll Cloud Build $build_id status"
    case "$status" in
      SUCCESS) break ;;
      QUEUED|WORKING|PENDING) sleep 5 ;;
      *) fail "Cloud Build $build_id ended with status $status" ;;
    esac
  done
}

sha256_file() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  else
    shasum -a 256 "$file" | awk '{print $1}'
  fi
}

json_get() {
  local file="$1"
  local expr="$2"
  local value
  value="$(node -e "const fs=require('fs'); const data=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const value=process.argv[2].split('.').reduce((o,k)=>o==null?undefined:o[k], data); if (value == null) process.exit(2); process.stdout.write(String(value));" "$file" "$expr")" \
    || fail "JSON property '$expr' not found in $file"
  printf '%s' "$value"
}

write_log_json() {
  local file="$1"
  shift
  mkdir -p "$(dirname "$file")"
  node - "$file" "$@" <<'NODE'
const fs = require('fs');
const [file, ...pairs] = process.argv.slice(2);
const data = {};
for (const pair of pairs) {
  const index = pair.indexOf('=');
  if (index === -1) continue;
  data[pair.slice(0, index)] = pair.slice(index + 1);
}
fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
NODE
}

prepare_frontend_from_manifest() {
  local manifest="$1"
  local output_dir="$2"
  local frontend_artifact
  local expected_sha
  frontend_artifact="$(json_get "$manifest" frontendArtifact)"
  expected_sha="$(json_get "$manifest" frontendSha256)"
  rm -rf "$output_dir"
  mkdir -p "$output_dir"
  local actual_sha
  actual_sha="$(sha256_file "$frontend_artifact")"
  [[ "$actual_sha" == "$expected_sha" ]] || fail "Frontend artifact checksum mismatch"
  tar -xzf "$frontend_artifact" -C "$output_dir"
}

# Builds the same scoped Content-Security-Policy shape as the repo's
# firebase.json (see that file), parameterized by host, so test/cutover/
# rollback/direct-prod deploys never fall back to the more permissive
# generic policy that was previously hardcoded here.
write_hosting_config() {
  local output_file="$1"
  local site="$2"
  local public_dir="$3"
  local service_name="$4"
  local region="$5"
  local domain_url="$6"
  node - "$output_file" "$site" "$public_dir" "$service_name" "$region" "$domain_url" <<'NODE'
const fs = require('fs');
const [outputFile, site, publicDir, serviceId, region, domainUrl] = process.argv.slice(2);
const host = String(domainUrl || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
if (!host) {
  console.error('write_hosting_config: domain_url is required to scope the CSP');
  process.exit(1);
}
const csp = [
  `default-src 'self' https://${host} https://www.google.com`,
  `script-src 'self' 'unsafe-eval' 'unsafe-inline' https://www.gstatic.com https://www.google.com`,
  `connect-src 'self' https://www.gstatic.com https://www.google.com https://${host} wss://${host} https://firebaseappcheck.googleapis.com https://content-firebaseappcheck.googleapis.com https://storage.googleapis.com https://tiles.openfreemap.org https://huggingface.co https://*.huggingface.co https://*.hf.co https://raw.githubusercontent.com`,
  `img-src 'self' https://${host} https://images.unsplash.com data: blob: https://www.gstatic.com https://www.google.com https://maps.googleapis.com https://maps.gstatic.com https://storage.googleapis.com https://places.googleapis.com`,
  `media-src 'self' https://${host} https://storage.googleapis.com blob:`,
  `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
  `font-src 'self' https://fonts.gstatic.com`,
  `frame-src 'self' https://www.google.com https://recaptcha.google.com https://www.openstreetmap.org`,
  `worker-src 'self' blob:`,
  `object-src 'none'`,
  `base-uri 'self'`,
  `frame-ancestors 'self'`,
  `form-action 'self'`,
  `upgrade-insecure-requests`,
].join('; ') + ';';
const config = {
  hosting: {
    site,
    public: publicDir,
    ignore: ['firebase.json', '**/.*', '**/node_modules/**'],
    headers: [
      {
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache, max-age=0' }, { key: 'Service-Worker-Allowed', value: '/' }],
      },
      {
        source: '/index.html',
        headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }],
      },
      {
        source: '**',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      {
        source: '/oauth/**',
        headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }, { key: 'Cache-Control', value: 'no-store, max-age=0' }],
      },
    ],
    rewrites: [
      { source: '/public/blog/**', run: { serviceId, region } },
      { source: '/sitemap-trip-blogs.xml', run: { serviceId, region } },
      { source: '/api/**', run: { serviceId, region } },
      { source: '/mcp', run: { serviceId, region } },
      { source: '/a2a', run: { serviceId, region } },
      { source: '/a2a/**', run: { serviceId, region } },
      { source: '/.well-known/agent-card.json', run: { serviceId, region } },
      { source: '/.well-known/openai-apps-challenge', run: { serviceId, region } },
      { source: '/.well-known/google-connected-apps', run: { serviceId, region } },
      { source: '/.well-known/oauth-protected-resource/**', run: { serviceId, region } },
      { source: '/.well-known/oauth-authorization-server/**', run: { serviceId, region } },
      { source: '/socket.io/**', run: { serviceId, region } },
      { source: '**', destination: '/index.html' },
    ],
  },
};
fs.writeFileSync(outputFile, JSON.stringify(config, null, 2) + '\n');
NODE
}

# All Phase 11 scripts must go through this helper rather than calling a bare
# `firebase` binary, which is not preinstalled on GitHub-hosted runners (the
# repo's existing firebase-hosting-*.yml workflows use the same npx pattern).
firebase_deploy_hosting() {
  local config_file="$1"
  local site="$2"
  local project_args=()
  if [[ -n "${GCLOUD_PROJECT_ID:-}" ]]; then
    project_args=(--project "$GCLOUD_PROJECT_ID")
  fi
  npx --yes firebase-tools deploy --config "$config_file" --only "hosting:$site" --non-interactive "${project_args[@]}"
}

# Returns the container image reference (with digest, when Cloud Run reports
# one) currently deployed to a Cloud Run service's latest ready revision.
live_service_image() {
  local service="$1"
  local region="$2"
  gcloud run services describe "$service" --region "$region" --format='value(spec.template.spec.containers[0].image)'
}

# Returns the URL Cloud Run assigned to a specific traffic tag (e.g. the
# "candidate" tag set by `gcloud run deploy --tag candidate`), so smoke tests
# can target the actual new revision instead of the service's public URL,
# which still points at the previous revision until traffic is shifted.
tagged_revision_url() {
  local service="$1"
  local region="$2"
  local tag="$3"
  gcloud run services describe "$service" --region "$region" --format=json \
    | node -e "const s=JSON.parse(require('fs').readFileSync(0,'utf8')); const tag=process.argv[1]; const entry=(s.status.traffic||[]).find(t=>t.tag===tag); if(!entry||!entry.url){process.exit(2);} process.stdout.write(entry.url);" "$tag"
}

# Writes the deploy audit trail through the internal deploy API instead of
# only a local JSON file, so cutover/rollback/teardown/direct-deploy
# operations show up in the same audit_log every other privileged action in
# this codebase uses. Best-effort: logs a warning and continues rather than
# failing the whole operation if the audit call itself fails.
write_deploy_audit_log() {
  local action="$1"
  local reason="$2"
  local release_manifest="$3"
  local details_json="${4:-{\}}"
  if [[ -z "${DEPLOY_AUDIT_API_URL:-}" || -z "${DEPLOY_WORKER_SHARED_SECRET:-}" ]]; then
    echo "WARNING: DEPLOY_AUDIT_API_URL/DEPLOY_WORKER_SHARED_SECRET not set; skipping durable audit_log write for $action" >&2
    return 0
  fi
  curl -sS -o /dev/null -w '%{http_code}' -X POST "$DEPLOY_AUDIT_API_URL/audit-log" \
    -H "X-Deploy-Worker-Secret: $DEPLOY_WORKER_SHARED_SECRET" \
    -H 'Content-Type: application/json' \
    -d "$(node -e "console.log(JSON.stringify({action: process.argv[1], reason: process.argv[2], actor: process.env.GITHUB_ACTOR || 'local', releaseManifest: process.argv[3], details: JSON.parse(process.argv[4])}))" "$action" "$reason" "$release_manifest" "$details_json")" \
    | grep -q '^2' || echo "WARNING: audit_log write for $action did not return 2xx" >&2
}
