-- Apply separately to the intended iTrader database before releasing the worker API.
-- No public schema or data API permissions. Only the owning backend role can access this state.
CREATE SCHEMA IF NOT EXISTS stock_runtime;
REVOKE ALL ON SCHEMA stock_runtime FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS stock_runtime.state (
  environment text NOT NULL CHECK (environment IN ('preview', 'production')),
  namespace text NOT NULL,
  payload text NOT NULL CHECK (octet_length(payload) <= 2097152),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (environment, namespace)
);
ALTER TABLE stock_runtime.state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON stock_runtime.state FROM PUBLIC, anon, authenticated, service_role;
