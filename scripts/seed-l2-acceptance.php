<?php
declare(strict_types=1);

use Relink\Resolver\Adapters\SqliteL2Repository;
use Relink\Resolver\Adapters\SqliteMigrator;
use Relink\Resolver\Adapters\SqliteResolverRepository;
use Relink\Resolver\Domain\AnchorUuid;
use Relink\Resolver\Domain\DescriptionLocation;
use Relink\Resolver\Domain\LifecycleState;
use Relink\Resolver\Domain\L2\Record;
use Relink\Resolver\Domain\L2\StatementPayload;
use Relink\Resolver\Domain\L2\TrustAnchorBinding;
use Relink\Resolver\Domain\ResolverRecord;
use Relink\Resolver\Tests\L2\Stage2TestSupport as Fixture;

// Public test-vector keys only. This tool deliberately creates a new temporary DB;
// never use an existing deployment database, even for a test deployment.
if (PHP_SAPI !== "cli" || $argc !== 3) {
    fwrite(STDERR, "Usage: php seed-l2-acceptance.php RESOLVER_CHECKOUT NEW_SQLITE_FILE\n");
    exit(1);
}
$checkout = realpath($argv[1]);
if ($checkout === false || !is_file($checkout . "/tests/L2/Stage2TestSupport.php")) {
    throw new RuntimeException("Resolver checkout with Stage2TestSupport.php is required");
}
$database = $argv[2];
$handle = fopen($database, "x");
if ($handle === false) {
    throw new RuntimeException("The fixture database path must not exist");
}
fclose($handle);
putenv("RELINK_DB_PATH=" . $database);
require $checkout . "/bootstrap.php";
require $checkout . "/tests/L2/Stage2TestSupport.php";

SqliteMigrator::migrate($database);
$resolver = new SqliteResolverRepository($database);
$l2 = new SqliteL2Repository($database);
$active = Fixture::ANCHOR_ID;
$suspended = substr($active, 0, -1) . "1";
$retired = substr($active, 0, -1) . "2";
$gap = substr($active, 0, -1) . "3";
foreach ([$active => LifecycleState::ACTIVE, $suspended => LifecycleState::SUSPENDED,
    $retired => LifecycleState::RETIRED, $gap => LifecycleState::ACTIVE] as $id => $lifecycle) {
    $resolver->insert(new ResolverRecord(new AnchorUuid($id), $lifecycle,
        new DescriptionLocation(Fixture::DESCRIPTION_LOCATION), Fixture::ENTITY_ID, null, null, null, 1));
}
$l2->storeBinding(Fixture::binding());
foreach (["Record0", "Record1", "Record2", "Record3", "Record4"] as $id) {
    $wire = Fixture::wire($id);
    $l2->appendRecord(Record::fromWire($wire), $wire);
}
$statement = Fixture::wire("S7");
$l2->appendStatement(StatementPayload::fromWire($statement), $statement);

// Independent anchor with a real missing generation 1, not a dropped database.
$key = L2Fixtures::keys()["key1"];
$l2->storeBinding(TrustAnchorBinding::fromPolicyChannel(
    $gap, Fixture::ENTITY_ID, $key["keyId"], $key["publicKey"], "ed25519", "epoch-0", 0,
));
$gap0 = Fixture::wireWithChanges("Record0", ["anchorId" => $gap], 1);
$digest = Record::fromWire($gap0)->payloadDigest();
$gap2 = Fixture::wireWithChanges("Record1", [
    "anchorId" => $gap, "recordGeneration" => 2, "prevRecordDigest" => $digest,
], 1);
foreach ([$gap0, $gap2] as $wire) {
    $l2->appendRecord(Record::fromWire($wire), $wire);
}
fwrite(STDOUT, "Created pinned L2 fixture database at T=" . Fixture::T . "\n");
