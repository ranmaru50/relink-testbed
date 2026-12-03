#!/usr/bin/env bash
# Local/test-runner evidence only. Never pointed at a public Resolver.
set -euo pipefail
resolver=$(cd "${1:?pinned Resolver checkout required}" && pwd)
testbed=$(pwd)
sha=$(git -C "$resolver" rev-parse HEAD)
[[ "$sha" == "${RELINK_RESOLVER_COMMIT:?expected full Resolver commit required}" ]]
unset RELINK_NATIVE_URL RELINK_CONTAINER_URL
tmp=$(mktemp -d)
nonce="${tmp##*.}"
name="relink-l2-evidence-${nonce,,}"
base="$name-base"
image="$name-fixture"
volume="$name-db"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  docker image rm "$image" "$base" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
docker build -t "$base" "$resolver"
printf 'FROM %s\n%s\n' "$base" \
  'RUN apt-get update && apt-get install -y --no-install-recommends libfaketime && rm -rf /var/lib/apt/lists/* && printf "KeepAlive Off\\n" >/etc/apache2/conf-enabled/zz-l2-evidence.conf' \
  | docker build -t "$image" -
lib=$(docker run --rm --entrypoint sh "$image" -c 'find /usr/lib -name libfaketime.so.1 -print -quit')
[[ -n "$lib" ]]
docker volume create "$volume" >/dev/null
docker run --rm --entrypoint php \
  --mount "type=volume,source=$volume,target=/var/lib/relink-resolver" \
  --mount "type=bind,source=$testbed/scripts/seed-l2-acceptance.php,target=/seed.php,readonly" \
  "$image" /seed.php /var/www /var/lib/relink-resolver/resolver.sqlite
sh "$resolver/bin/acceptance-certificate.sh" "$tmp/tls" >/dev/null 2>&1

# Pin only the isolated container process clock, never the runner clock.
docker run -d --name "$name" --publish '127.0.0.1::443' \
  --mount "type=volume,source=$volume,target=/var/lib/relink-resolver" \
  --mount "type=bind,source=$tmp/tls,target=/etc/relink/tls,readonly" \
  --env RELINK_ENV=acceptance --env RELINK_SERVICE_PREFIX=/relink \
  --env RELINK_TLS_ENABLED=1 --env RELINK_ADMIN_ALLOW_HTTP=0 \
  --env RELINK_L2_MAX_AGE=600 --env RELINK_L2_SNAPSHOT_MAX_AGE=600 \
  --env TZ=UTC --env LD_PRELOAD="$lib" \
  --env 'FAKETIME=2026-02-02 02:13:20' --env FAKETIME_DONT_FAKE_MONOTONIC=1 \
  "$image" >/dev/null

port=$(docker port "$name" 443/tcp)
[[ "$port" =~ ^127\.0\.0\.1:[0-9]+$ ]]
url="https://$port"
fixture_url="$url/relink/550e8400-e29b-41d4-a716-446655440000?l=2"
ready=false
for _ in $(seq 1 20); do
  if curl --silent --fail --max-time 2 --cacert "$tmp/tls/cert.pem" "$fixture_url" >/dev/null; then
    ready=true
    break
  fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  docker logs "$name"
  exit 1
fi
[[ "$(docker exec "$name" php -r 'echo time();')" == 1769998400 ]]
out="$testbed/reports/l2-container-evidence"
mkdir -p "$out"
status=0
NODE_EXTRA_CA_CERTS="$tmp/tls/cert.pem" RELINK_CONTAINER_URL="$url" \
  RELINK_RESOLVER_COMMIT="$sha" RELINK_L2_FIXTURE_MODE=pinned-t RELINK_L2_CACHE_BOUND=600 \
  RELINK_L2_OUTPUT_DIR="$out" pnpm exec tsx src/conformance/l2/run.ts || status=$?
if [[ "$status" != 0 && "$status" != 2 ]]; then
  exit "$status"
fi

node --input-type=module - "$out/container.json" "$sha" "$status" <<'NODE'
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const [path, sha, status] = process.argv.slice(2);
const report = JSON.parse(readFileSync(path, "utf8"));
assert.equal(report.profile, "container");
assert.equal(report.resolverCommit, sha);
assert.equal(report.results.length, 91);
const server = report.results.filter(r => r.target === "L2-SERVER");
assert.equal(server.length, 8);
assert.ok(server.every(r => r.profile === "container"));
assert.equal(report.results.filter(r => r.result === "FAIL").length, 0);
assert.equal(status, report.results.some(r => r.result === "NOT-EVALUATED") ? "2" : "0");
for (const row of server) console.log(row.caseId, row.result);
NODE
if [[ "$status" == 2 ]]; then
  echo "::warning::Observed checks succeeded, but NOT-EVALUATED cases remain. This workflow does not certify conformance."
fi
