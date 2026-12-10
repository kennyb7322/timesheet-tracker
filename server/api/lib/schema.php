<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

const RB_SCHEMA_VERSION = 3;

/** Full schema (SPEC 3). All timestamps are integer epoch seconds (UTC). */
function rb_schema_sql(): array
{
    return [
"CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
"CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'rider' CHECK (role IN ('rider','driver','both')),
  default_payment_method TEXT NOT NULL DEFAULT 'cash',
  rating REAL NOT NULL DEFAULT 5.0, rating_sum INTEGER NOT NULL DEFAULT 0, rating_count INTEGER NOT NULL DEFAULT 0,
  avatar_color TEXT NOT NULL DEFAULT '#5B8DEF',
  is_online INTEGER NOT NULL DEFAULT 0,
  current_lat REAL, current_lng REAL, position_at INTEGER,
  hourly_rate REAL NOT NULL DEFAULT 45.0,
  tokens_valid_after INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0, demo_slot INTEGER,
  demo_pair TEXT NOT NULL DEFAULT '',
  expires_at INTEGER,
  deleted_at INTEGER, created_at INTEGER NOT NULL)",
"CREATE INDEX IF NOT EXISTS idx_users_online ON users(is_online, role)",
"CREATE INDEX IF NOT EXISTS idx_users_pair ON users(demo_pair)",
"CREATE INDEX IF NOT EXISTS idx_users_slot ON users(demo_slot)",
"CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT, driver_id INTEGER NOT NULL REFERENCES users(id),
  make TEXT NOT NULL, model TEXT NOT NULL, year INTEGER NOT NULL DEFAULT 2020, color TEXT NOT NULL DEFAULT '',
  plate TEXT NOT NULL DEFAULT '', seats INTEGER NOT NULL DEFAULT 4,
  tier TEXT NOT NULL DEFAULT 'standard' CHECK (tier IN ('standard','xl','lux','cargo')),
  is_default INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
"CREATE INDEX IF NOT EXISTS idx_vehicles_driver ON vehicles(driver_id)",
"CREATE TABLE IF NOT EXISTS rides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rider_id INTEGER NOT NULL REFERENCES users(id),
  driver_id INTEGER REFERENCES users(id),
  preferred_driver_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'ride' CHECK (kind IN ('ride','delivery','freight')),
  mode TEXT NOT NULL DEFAULT 'dropoff' CHECK (mode IN ('dropoff','hourly')),
  tier TEXT NOT NULL DEFAULT 'standard' CHECK (tier IN ('standard','xl','lux','cargo')),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','accepted','arriving','in_progress','completed','cancelled')),
  pickup_address TEXT NOT NULL, pickup_lat REAL NOT NULL DEFAULT 37.7749, pickup_lng REAL NOT NULL DEFAULT -122.4194,
  dropoff_address TEXT NOT NULL DEFAULT '', dropoff_lat REAL NOT NULL DEFAULT 0, dropoff_lng REAL NOT NULL DEFAULT 0,
  stops_json TEXT NOT NULL DEFAULT '[]', stops_done INTEGER NOT NULL DEFAULT 0, preferences_json TEXT NOT NULL DEFAULT '[]',
  scheduled_time TEXT NOT NULL DEFAULT '', scheduled_at INTEGER,
  duration_hours REAL NOT NULL DEFAULT 0, hourly_rate REAL NOT NULL DEFAULT 0,
  distance_miles REAL NOT NULL DEFAULT 0, distance_source TEXT NOT NULL DEFAULT '', est_minutes INTEGER NOT NULL DEFAULT 0,
  passengers INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '',
  item_desc TEXT NOT NULL DEFAULT '', item_size TEXT NOT NULL DEFAULT '', recipient_name TEXT NOT NULL DEFAULT '',
  recipient_phone TEXT NOT NULL DEFAULT '', handoff_instructions TEXT NOT NULL DEFAULT '',
  leave_with TEXT NOT NULL DEFAULT '', relay INTEGER NOT NULL DEFAULT 0,
  consent INTEGER NOT NULL DEFAULT 0, share_phone INTEGER NOT NULL DEFAULT 0,
  share_contact_name TEXT NOT NULL DEFAULT '', share_contact_phone TEXT NOT NULL DEFAULT '',
  pickup_pin TEXT, delivery_pin TEXT,
  share_token TEXT NOT NULL UNIQUE,
  handoff_open INTEGER NOT NULL DEFAULT 0, handoff_pin TEXT, handoff_meet_address TEXT NOT NULL DEFAULT '',
  handoff_note TEXT NOT NULL DEFAULT '', handoff_offered_at INTEGER, handoff_offered_by INTEGER,
  proof_file TEXT, proof_bytes INTEGER NOT NULL DEFAULT 0, flag TEXT,
  fare_estimate REAL NOT NULL DEFAULT 0, final_fare REAL NOT NULL DEFAULT 0, tip REAL NOT NULL DEFAULT 0,
  fare_json TEXT NOT NULL DEFAULT '{}',
  payment_method TEXT NOT NULL DEFAULT 'cash',
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','failed')),
  payment_reference TEXT NOT NULL DEFAULT '',
  demo_pair TEXT NOT NULL DEFAULT '',
  synthetic INTEGER NOT NULL DEFAULT 0,
  demo_driver_id INTEGER, demo_dispatch_at INTEGER, demo_go INTEGER, demo_t0 INTEGER,
  queued_at INTEGER NOT NULL,
  activity_at INTEGER NOT NULL,
  end_requested_at INTEGER,
  created_at INTEGER NOT NULL, accepted_at INTEGER, started_at INTEGER, completed_at INTEGER,
  cancelled_at INTEGER, updated_at INTEGER NOT NULL)",
"CREATE INDEX IF NOT EXISTS idx_rides_status ON rides(status, queued_at)",
"CREATE INDEX IF NOT EXISTS idx_rides_pair ON rides(demo_pair, status, queued_at)",
"CREATE INDEX IF NOT EXISTS idx_rides_rider ON rides(rider_id, created_at)",
"CREATE INDEX IF NOT EXISTS idx_rides_driver ON rides(driver_id)",
"CREATE TABLE IF NOT EXISTS ride_legs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id), seq INTEGER NOT NULL CHECK (seq IN (1,2)),
  driver_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','handed_off','completed','cancelled')),
  from_address TEXT NOT NULL DEFAULT '', to_address TEXT NOT NULL DEFAULT '',
  vehicle_json TEXT NOT NULL DEFAULT 'null',
  started_at INTEGER NOT NULL, ended_at INTEGER, UNIQUE (ride_id, seq))",
"CREATE INDEX IF NOT EXISTS idx_legs_driver ON ride_legs(driver_id)",
"CREATE TABLE IF NOT EXISTS custody_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id), ts INTEGER NOT NULL,
  type TEXT NOT NULL, actor_id INTEGER, actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT 'system', note TEXT NOT NULL DEFAULT '', verified INTEGER NOT NULL DEFAULT 0)",
"CREATE INDEX IF NOT EXISTS idx_events_ride ON custody_events(ride_id, id)",
"CREATE TABLE IF NOT EXISTS ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id),
  rater_id INTEGER NOT NULL REFERENCES users(id), ratee_id INTEGER NOT NULL REFERENCES users(id),
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5), tip REAL NOT NULL DEFAULT 0, tip_charged INTEGER NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (ride_id, rater_id))",
"CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id),
  user_id INTEGER NOT NULL REFERENCES users(id), amount REAL NOT NULL, cents INTEGER NOT NULL DEFAULT 0, method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  reference TEXT NOT NULL DEFAULT '', provider_ref TEXT NOT NULL DEFAULT '', checkout_url TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
"CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id, created_at)",
"CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_open ON payments(ride_id) WHERE status IN ('pending','paid')",
"CREATE TABLE IF NOT EXISTS fuel_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, driver_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL,
  gallons REAL NOT NULL, price_per_gallon REAL NOT NULL, total REAL NOT NULL, odometer INTEGER,
  station TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)",
"CREATE INDEX IF NOT EXISTS idx_fuel_driver ON fuel_logs(driver_id, date)",
"CREATE TABLE IF NOT EXISTS rate_limits (bucket TEXT NOT NULL, k TEXT NOT NULL, window_start INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bucket, k, window_start))",
"CREATE TABLE IF NOT EXISTS pin_attempts (ride_id INTEGER NOT NULL, scope TEXT NOT NULL, user_id INTEGER NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0, window_start INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY (ride_id, scope, user_id))",
    ];
}

/**
 * Additive column migrations: [table, column, definition]. Applied (if the column is missing) by every
 * schema upgrade, so a database created by an earlier version keeps working.
 */
function rb_schema_additions(): array
{
    return [
        ['users', 'tokens_valid_after', 'INTEGER NOT NULL DEFAULT 0'],
        ['users', 'demo_slot', 'INTEGER'],
        ['users', 'demo_pair', "TEXT NOT NULL DEFAULT ''"],
        ['users', 'expires_at', 'INTEGER'],
        ['users', 'demo_ip', "TEXT NOT NULL DEFAULT ''"],
        ['rides', 'distance_source', "TEXT NOT NULL DEFAULT ''"],
        ['rides', 'est_minutes', 'INTEGER NOT NULL DEFAULT 0'],
        ['rides', 'scheduled_at', 'INTEGER'],
        ['rides', 'payment_reference', "TEXT NOT NULL DEFAULT ''"],
        ['rides', 'demo_pair', "TEXT NOT NULL DEFAULT ''"],
        ['rides', 'synthetic', 'INTEGER NOT NULL DEFAULT 0'],
        ['rides', 'queued_at', 'INTEGER NOT NULL DEFAULT 0'],
        ['rides', 'activity_at', 'INTEGER NOT NULL DEFAULT 0'],
        ['rides', 'end_requested_at', 'INTEGER'],
        ['payments', 'cents', 'INTEGER NOT NULL DEFAULT 0'],
        ['payments', 'provider_ref', "TEXT NOT NULL DEFAULT ''"],
        ['payments', 'checkout_url', "TEXT NOT NULL DEFAULT ''"],
        ['ratings', 'tip_charged', 'INTEGER NOT NULL DEFAULT 0'],
    ];
}

function rb_schema_version(PDO $pdo): int
{
    try {
        $v = $pdo->query("SELECT v FROM meta WHERE k='schema_version'")->fetchColumn();
        return $v === false ? 0 : (int)$v;
    } catch (Throwable $e) {
        return 0;
    }
}

/** Create or migrate the schema inside BEGIN IMMEDIATE after re-checking meta, so concurrent first requests cannot double-create. */
function rb_schema_ensure(PDO $pdo): void
{
    if (rb_schema_version($pdo) >= RB_SCHEMA_VERSION) return;
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $cur = rb_schema_version($pdo);
        if ($cur < RB_SCHEMA_VERSION) {
            foreach (rb_schema_sql() as $sql) $pdo->exec($sql);
            // light migrations: add columns an older database may lack
            foreach (rb_schema_additions() as [$table, $col, $def]) {
                $have = [];
                foreach ($pdo->query("PRAGMA table_info($table)")->fetchAll() as $c) $have[] = $c['name'];
                if ($have && !in_array($col, $have, true)) $pdo->exec("ALTER TABLE $table ADD COLUMN $col $def");
            }
            $ins = $pdo->prepare('INSERT OR IGNORE INTO meta(k,v) VALUES(?,?)');
            $ins->execute(['last_housekeeping', '0']);
            $ins->execute(['demo_seed_version', '0']);
            if ($pdo->query("SELECT 1 FROM meta WHERE k='dummy_hash'")->fetchColumn() === false) {
                $ins->execute(['dummy_hash', rb_hash_password(bin2hex(random_bytes(16)))]);
            }
            $pdo->prepare("INSERT INTO meta(k,v) VALUES('schema_version',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
                ->execute([(string)RB_SCHEMA_VERSION]);
        }
        $pdo->exec('COMMIT');
    } catch (Throwable $e) {
        try {
            $pdo->exec('ROLLBACK');
        } catch (Throwable $e2) {
        }
        throw $e;
    }
}
