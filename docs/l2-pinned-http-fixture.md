# Resolver L2 pinned HTTP fixture profile

This profile tests the HTTP contract against an actual Resolver, not a production
dataset. The Anchor UUIDs and signing keys are published test vectors. Never seed a
public or shared deployment, and never change a machine's system clock.

## Native, on an isolated Linux test host

Use the `relink-resolver` checkout to test (`26b05a9162f72f99c585b4e67050098d4ba3bf5e`
for the baseline, the [merge of Resolver PR #31 into main](https://github.com/ranmaru50/relink-resolver/pull/31)),
PHP 8.5 with PDO SQLite and sodium, and `libfaketime`.
Run these commands from the Testbed repository. Set `RESOLVER` to the absolute
path to the Resolver checkout and `FAKETIME_SO` to the absolute path to
`libfaketime.so.1` for the installed architecture. Use an unused loopback port.

```sh
set -eu
TESTBED=$PWD
DBDIR=$(mktemp -d)
DB=$DBDIR/resolver.sqlite
PORT=18481
php scripts/seed-l2-acceptance.php "$RESOLVER" "$DB"
PINNED='2026-02-02 02:13:20' # UTC, 1769998400
test "$(TZ=UTC LD_PRELOAD="$FAKETIME_SO" FAKETIME="$PINNED" \
  php -r 'echo time();')" = 1769998400
(
  cd "$RESOLVER"
  exec env TZ=UTC LD_PRELOAD="$FAKETIME_SO" FAKETIME="$PINNED" \
    FAKETIME_DONT_FAKE_MONOTONIC=1 RELINK_DB_PATH="$DB" \
    RELINK_ENV=development RELINK_SERVICE_PREFIX=/relink \
    RELINK_L2_MAX_AGE=600 RELINK_L2_SNAPSHOT_MAX_AGE=600 \
    php -S "127.0.0.1:$PORT" public/index.php
) >"$DBDIR/php.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for attempt in 1 2 3 4 5; do
  curl -fsS "http://127.0.0.1:$PORT/relink/550e8400-e29b-41d4-a716-446655440000?l=2" >/dev/null && break
  sleep 1
done
curl -fsS "http://127.0.0.1:$PORT/relink/550e8400-e29b-41d4-a716-446655440000?l=2" >/dev/null
cd "$TESTBED"
RELINK_NATIVE_URL="http://127.0.0.1:$PORT" \
RELINK_RESOLVER_COMMIT="$(git -C "$RESOLVER" rev-parse HEAD)" \
RELINK_L2_FIXTURE_MODE=pinned-t RELINK_L2_CACHE_BOUND=600 \
  pnpm exec tsx src/conformance/l2/run.ts
```

The seeder refuses an existing database path. It creates an ACTIVE Anchor
with S7 and Records 0–4, SUSPENDED and RETIRED registry entries, and an independent
ACTIVE Anchor with Record 0 and Record 2 but no Record 1. Unknown UUIDs stay unseeded.
For this pinned Reference Resolver fixture, the expected gap response is HTTP 500
without authority material. This is not a generic L2 status restriction: §6.1 also
allows 503 for internal failure, but a bare 503 cannot prove gap detection.
Use the same process-local clock, fresh fixture DB, and cache settings for a dedicated
Apache/PHP instance. Prevent fixed-clock interference with server timeouts
(for example, disable keep-alive in a standalone Apache test configuration).

For a Container run, build the Resolver image from the tested commit and use a
disposable test image or container with the architecture-matched `libfaketime`
available **inside** it. Seed a new mounted DB and configure the same environment in
the test container, including `TZ=UTC` and `FAKETIME_DONT_FAKE_MONOTONIC=1`.
Verify that a PHP process inside it returns `1769998400` for `time()` under those
settings. Publish only to `127.0.0.1`, and use `RELINK_CONTAINER_URL` in place of
`RELINK_NATIVE_URL`. Keep the HTTP client clock and any public Resolver untouched.

## Reading the report

Only the eight `L2-SERVER` rows contact the live server; the 83 other cases are
`testbed-in-process`. Statement cache max-age is compared against
`min(configured bound, signed expiresAt - 1769998400)`. The report records both
inputs and the observed Cache-Control. The baseline run does not certify a
separate issuer profile requiring immediate freshness or a dedicated storage-outage
503. HTTP status or unchanged response bytes alone do not establish internal
non-mutation, logging policy, admin separation, or absence of outbound calls.
`NOT-EVALUATED` retains any observed subchecks and names the missing evidence;
it is neither conformance nor a protocol failure. Provide isolated before/after
state, lookup/log instrumentation, and an egress sentinel, as applicable,
before claiming full server conformance.

The CLI always writes the report once the suite starts. Exit `1` signals a failed
observed check; live exit `2` signals unverified requirements with no observed
failures. A default offline run can exit `0` with disclosed coverage gaps.

## GitHub Actions evidence

The Resolver L2 container evidence workflow builds the pinned Resolver image on an
isolated runner and serves the pinned fixture over loopback HTTPS. Its private test
certificate is trusted only by the test client. The artifact contains the raw
Testbed report; a green evidence workflow with NOT-EVALUATED rows does not mean
full conformance. No public Resolver, production keys, or device operations are used.
