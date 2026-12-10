-- Separate native management authority from unbound login; existing credentials stay unchanged.
ALTER TABLE native_auth_transactions
  ADD COLUMN purpose text NOT NULL DEFAULT 'login' CHECK (purpose IN ('login','native_reauth')),
  ADD COLUMN native_session_id uuid REFERENCES app_sessions(id),
  ADD COLUMN target_provider text CHECK (target_provider IN ('vk','yandex')),
  ADD COLUMN target_identity_id uuid,
  ADD COLUMN target_created_at timestamptz,
  ADD COLUMN target_identity_hash text,
  ADD COLUMN reauth_started_at timestamptz,
  ADD COLUMN proof_verified_at timestamptz,
  ADD COLUMN proof_expires_at timestamptz,
  ADD COLUMN proof_hash text UNIQUE,
  ADD COLUMN proof_consumed_at timestamptz,
  ADD COLUMN retain_until timestamptz,
  ADD CONSTRAINT native_reauth_binding CHECK (
    (purpose='login' AND native_session_id IS NULL AND target_provider IS NULL AND target_identity_id IS NULL
      AND target_created_at IS NULL AND target_identity_hash IS NULL AND reauth_started_at IS NULL
      AND proof_verified_at IS NULL AND proof_expires_at IS NULL AND proof_hash IS NULL AND proof_consumed_at IS NULL AND retain_until IS NULL)
    OR (purpose='native_reauth' AND user_id IS NOT NULL AND native_session_id IS NOT NULL AND browser_session_id IS NULL
      AND target_provider IS NOT NULL AND target_identity_id IS NOT NULL AND target_created_at IS NOT NULL AND target_identity_hash IS NOT NULL)),
  ADD CONSTRAINT native_reauth_proof_lifetime CHECK (
    (proof_verified_at IS NULL AND proof_expires_at IS NULL)
    OR (purpose='native_reauth' AND completed_at IS NOT NULL AND reauth_started_at IS NOT NULL
      AND proof_verified_at IS NOT NULL AND proof_expires_at IS NOT NULL AND proof_expires_at>proof_verified_at
      AND proof_expires_at<=proof_verified_at+interval '10 minutes')),
  ADD CONSTRAINT native_reauth_proof_state CHECK (
    (proof_hash IS NULL OR (purpose='native_reauth' AND proof_verified_at IS NOT NULL AND consumed_at IS NOT NULL))
    AND (proof_consumed_at IS NULL OR (proof_hash IS NOT NULL AND retain_until IS NOT NULL AND retain_until>=proof_consumed_at+interval '24 hours')));
ALTER TABLE auth_transactions DROP CONSTRAINT auth_transactions_purpose_check;
ALTER TABLE auth_transactions DROP CONSTRAINT auth_transactions_link_bound_chk;
ALTER TABLE auth_transactions ADD COLUMN native_transaction_hash text REFERENCES native_auth_transactions(id_hash) ON DELETE CASCADE;
ALTER TABLE auth_transactions ADD CONSTRAINT auth_transactions_purpose_check CHECK (purpose IN ('login','link','native_reauth'));
ALTER TABLE auth_transactions ADD CONSTRAINT auth_transactions_link_bound_chk CHECK (
  (purpose='login' AND bound_user_id IS NULL AND bound_session_id IS NULL AND native_transaction_hash IS NULL)
  OR (purpose='link' AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL AND native_transaction_hash IS NULL)
  OR (purpose='native_reauth' AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL AND native_transaction_hash IS NOT NULL));
CREATE UNIQUE INDEX auth_transactions_native_once ON auth_transactions(native_transaction_hash) WHERE native_transaction_hash IS NOT NULL;
DROP INDEX native_auth_transactions_expiry;
CREATE INDEX native_auth_transactions_expiry ON native_auth_transactions
 (GREATEST(expires_at,COALESCE(code_expires_at,expires_at),COALESCE(proof_expires_at,expires_at),COALESCE(retain_until,expires_at)));
