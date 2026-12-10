DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM native_auth_transactions WHERE purpose='native_attach')
 OR EXISTS(SELECT 1 FROM auth_transactions WHERE purpose='native_attach') THEN
   RAISE EXCEPTION 'native attach state must expire before rollback';
 END IF;
END $$;
ALTER TABLE native_auth_transactions DROP CONSTRAINT native_attach_payload,
 DROP CONSTRAINT native_auth_transactions_purpose_check, DROP CONSTRAINT native_reauth_binding,
 DROP CONSTRAINT native_reauth_proof_lifetime, DROP CONSTRAINT native_reauth_proof_state;
ALTER TABLE native_auth_transactions
 ADD CONSTRAINT native_auth_transactions_purpose_check CHECK(purpose IN ('login','native_reauth')),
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
ALTER TABLE native_auth_transactions DROP COLUMN attach_identity_ciphertext, DROP COLUMN attach_identity_hash;
ALTER TABLE auth_transactions DROP CONSTRAINT auth_transactions_purpose_check;
ALTER TABLE auth_transactions DROP CONSTRAINT auth_transactions_link_bound_chk;
ALTER TABLE auth_transactions ADD CONSTRAINT auth_transactions_purpose_check CHECK (purpose IN ('login','link','native_reauth'));
ALTER TABLE auth_transactions ADD CONSTRAINT auth_transactions_link_bound_chk CHECK (
  (purpose='login' AND bound_user_id IS NULL AND bound_session_id IS NULL AND native_transaction_hash IS NULL)
  OR (purpose='link' AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL AND native_transaction_hash IS NULL)
  OR (purpose='native_reauth' AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL AND native_transaction_hash IS NOT NULL));
