#!/usr/bin/env bash
# Build, push, and deploy the two-container Cloud Run service.
# Default is a dry-run. Set DEPLOY_LIVE=1 to execute.
# Does not apply GKE manifests. Does not print secret values.
# Do not enable xtrace: an exported QUACK_TOKEN would leak into the trace.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PROJECT_ID="propane-galaxy-498403-n8"
REGION="us-west1"
AR_HOST="${REGION}-docker.pkg.dev"
AR_REPO="${AR_HOST}/${PROJECT_ID}/stackgen-web"
SA_NAME="sre-demo-vertex-sa"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
SERVICE="sre-standard-agent-demo"
TAG="${IMAGE_TAG:-wave5b-quackfix}"
PLATFORM="${DOCKER_PLATFORM:-linux/amd64}"
RUNTIME_IMAGE="${AR_REPO}/sre-agent-runtime:${TAG}"
DUCK_IMAGE="${AR_REPO}/duckdb-context-graph:${TAG}"
ALLOWED_ROLES=(
  "roles/aiplatform.user"
  "roles/datastore.user"
)

if [[ "${GCP_PROJECT:-$PROJECT_ID}" != "$PROJECT_ID" ]]; then
  echo "refusing: GCP project must be ${PROJECT_ID}" >&2
  exit 1
fi
if [[ "${GCP_REGION:-$REGION}" != "$REGION" ]]; then
  echo "refusing: region must be ${REGION}" >&2
  exit 1
fi
if [[ ! "$TAG" =~ ^[A-Za-z0-9_.-]+$ ]]; then
  echo "refusing: IMAGE_TAG must match [A-Za-z0-9_.-]+" >&2
  exit 1
fi

LIVE=0
if [[ "${DEPLOY_LIVE:-0}" == "1" ]]; then
  LIVE=1
fi

if [[ -n "${QUACK_TOKEN:-}" ]]; then
  echo "note: QUACK_TOKEN is set in the environment and is not printed."
  echo "note: cloudrun-service.yaml keeps the demo token baked into docker/duckdb/init.sql."
  echo "note: a different token requires a sidecar image rebuild; this script does not rewrite it."
fi

step() {
  local label="$1"
  shift
  echo "== ${label}"
  if [[ "$LIVE" -eq 1 ]]; then
    "$@"
  else
    printf 'dry-run:'
    printf ' %q' "$@"
    printf '\n'
  fi
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "missing required command: $1" >&2
    exit 1
  fi
}

echo "mode: $([[ "$LIVE" -eq 1 ]] && echo LIVE || echo DRY-RUN)"
echo "service: ${SERVICE} project: ${PROJECT_ID} region: ${REGION}"
echo "images: ${RUNTIME_IMAGE} ${DUCK_IMAGE}"
echo "platform: ${PLATFORM}"
echo "flags: --min-instances=0 --max-instances=1 --no-cpu-throttling --cpu-boost"
echo "service account: ${SA_EMAIL}"
echo "roles: ${ALLOWED_ROLES[*]}"

require_cmd docker
require_cmd gcloud

step "build sre-agent-runtime" \
  docker build --platform "$PLATFORM" -f Dockerfile -t "$RUNTIME_IMAGE" "$ROOT"
step "build duckdb-context-graph" \
  docker build --platform "$PLATFORM" -f Dockerfile.duckdb -t "$DUCK_IMAGE" "$ROOT"
step "configure artifact registry docker auth" \
  gcloud auth configure-docker "$AR_HOST" --quiet
step "push sre-agent-runtime" docker push "$RUNTIME_IMAGE"
step "push duckdb-context-graph" docker push "$DUCK_IMAGE"

if [[ "$LIVE" -eq 1 ]]; then
  echo "== ensure service account"
  if gcloud iam service-accounts describe "$SA_EMAIL" --project="$PROJECT_ID" >/dev/null 2>&1; then
    echo "service account present"
  else
    gcloud iam service-accounts create "$SA_NAME" \
      --project="$PROJECT_ID" \
      --display-name="sre demo vertex and firestore"
  fi
else
  echo "== ensure service account"
  echo "dry-run: gcloud iam service-accounts describe ${SA_EMAIL} --project=${PROJECT_ID} || gcloud iam service-accounts create ${SA_NAME} --project=${PROJECT_ID}"
fi

for role in "${ALLOWED_ROLES[@]}"; do
  step "bind ${role}" \
    gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${SA_EMAIL}" \
    --role="$role" \
    --condition=None \
    --quiet
done

if [[ "$LIVE" -eq 1 ]]; then
  echo "== assert service account roles"
  roles="$(gcloud projects get-iam-policy "$PROJECT_ID" \
    --flatten="bindings[].members" \
    --filter="bindings.members:serviceAccount:${SA_EMAIL}" \
    --format="value(bindings.role)")"
  while IFS= read -r role; do
    [[ -z "$role" ]] && continue
    case "$role" in
      roles/aiplatform.user|roles/datastore.user) ;;
      *)
        echo "refusing: ${SA_EMAIL} has role ${role} outside aiplatform.user and datastore.user" >&2
        exit 1
        ;;
    esac
  done <<<"$roles"
  echo "service account roles are within the allowlist"
else
  echo "== assert service account roles"
  echo "dry-run: fail if ${SA_EMAIL} has any project role other than roles/aiplatform.user or roles/datastore.user"
fi

step "enable firestore.googleapis.com" \
  gcloud services enable firestore.googleapis.com --project="$PROJECT_ID"

if [[ "$LIVE" -eq 1 ]]; then
  echo "== ensure Firestore database (default)"
  if gcloud firestore databases describe --database="(default)" --project="$PROJECT_ID" >/dev/null 2>&1; then
    echo "firestore database (default) already exists"
  else
    gcloud firestore databases create \
      --database="(default)" \
      --location="$REGION" \
      --type=firestore-native \
      --project="$PROJECT_ID"
  fi
else
  echo "== ensure Firestore database (default)"
  echo "dry-run: gcloud firestore databases describe --database=(default) --project=${PROJECT_ID} || gcloud firestore databases create --database=(default) --location=${REGION} --type=firestore-native --project=${PROJECT_ID}"
fi

RENDERED="$(mktemp)"
trap 'rm -f "$RENDERED"' EXIT
sed \
  -e "s#${AR_REPO}/sre-agent-runtime:[A-Za-z0-9_.-]*#${RUNTIME_IMAGE}#" \
  -e "s#${AR_REPO}/duckdb-context-graph:[A-Za-z0-9_.-]*#${DUCK_IMAGE}#" \
  "$ROOT/cloudrun-service.yaml" >"$RENDERED"

if grep -E '^kind:[[:space:]]*(Deployment|StatefulSet|DaemonSet)[[:space:]]*$' "$RENDERED" >/dev/null; then
  echo "refusing: rendered manifest contains a GKE workload kind" >&2
  exit 1
fi
if ! grep -q "sre-agent-runtime:${TAG}" "$RENDERED"; then
  echo "refusing: rendered manifest is missing ${RUNTIME_IMAGE}" >&2
  exit 1
fi
if ! grep -q "duckdb-context-graph:${TAG}" "$RENDERED"; then
  echo "refusing: rendered manifest is missing ${DUCK_IMAGE}" >&2
  exit 1
fi
if grep -E '^[[:space:]]*[^#[:space:]].*kubectl|^[[:space:]]*kubectl' "$RENDERED" >/dev/null; then
  echo "refusing: rendered manifest invokes a cluster CLI" >&2
  exit 1
fi

REPLACE_FILE="$ROOT/cloudrun-service.yaml"
if ! cmp -s "$REPLACE_FILE" "$RENDERED"; then
  REPLACE_FILE="${ROOT}/.cloudrun-service.${TAG}.yaml"
  cp "$RENDERED" "$REPLACE_FILE"
  echo "note: wrote ${REPLACE_FILE} because IMAGE_TAG=${TAG} differs from cloudrun-service.yaml"
fi

step "replace Cloud Run service" \
  gcloud run services replace "$REPLACE_FILE" \
  --region="$REGION" \
  --project="$PROJECT_ID" \
  --quiet

if [[ "$LIVE" -ne 1 ]]; then
  echo "dry-run complete. Set DEPLOY_LIVE=1 to execute. Secret values were not printed."
fi
