-- The Stars reconciliation's own read position (R5, cut 4.7 key decision 2): ONE row, so a nightly tail read starts
-- where the last one stopped instead of paging the whole history again.
-- The job writes nothing else: no statement of server/src/telegram/reconcile.rs or server/src/db/reconcile.rs writes
-- payments, orders or entitlements (S-R5a), and the job never grants and never triggers a refund (S-R5b, S-R5c).
-- Same dialect as 0001-0008: every integer is BIGINT (Rust i64) except the singleton key, times are unix seconds,
-- every constraint is named (tests assert (SQLSTATE, constraint)).
CREATE TABLE reconcile_state (                      -- exactly one row: the job's bookkeeping, never a money fact
  id          SMALLINT NOT NULL DEFAULT 1,         -- the singleton key; the CHECK below keeps it at 1
  next_offset BIGINT   NOT NULL DEFAULT 0,         -- how many transactions were read from the start of the list:
                                                   -- the tail read's offset
  updated_at  BIGINT   NOT NULL DEFAULT 0,         -- the clock of the run that wrote the position
  CONSTRAINT reconcile_state_pkey          PRIMARY KEY (id),
  CONSTRAINT reconcile_state_singleton     CHECK (id = 1),
  CONSTRAINT reconcile_state_offset_nonneg CHECK (next_offset >= 0),
  CONSTRAINT reconcile_state_time_nonneg   CHECK (updated_at >= 0)
);
INSERT INTO reconcile_state (id, next_offset, updated_at) VALUES (1, 0, 0);
