-- Never discard an in-flight proof or receipt to make an older binary fit.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM native_auth_transactions WHERE purpose='native_reauth')
   OR EXISTS(SELECT 1 FROM auth_transactions WHERE purpose='native_reauth') THEN
   RAISE EXCEPTION 'native reauth state must expire and be pruned before rollback';
 END IF;
END $$;
DROP INDEX auth_transactions_native_once;
ALTER TABLE auth_transactions DROP CONSTRAINT auth_transactions_link_bound_chk;
ALTER TABLE auth_transactions DROP CONSTRAINT auth_transactions_purpose_check;
ALTER TABLE auth_transactions DROP COLUMN native_transaction_hash;
ALTER TABLE auth_transactions ADD CONSTRAINT auth_transactions_purpose_check CHECK(purpose IN ('login','link'));
ALTER TABLE auth_transactions ADD CONSTRAINT auth_transactions_link_bound_chk CHECK(
 (purpose='login' AND bound_user_id IS NULL AND bound_session_id IS NULL)
 OR (purpose='link' AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL));
DROP INDEX native_auth_transactions_expiry;
ALTER TABLE native_auth_transactions DROP CONSTRAINT native_reauth_binding, DROP CONSTRAINT native_reauth_proof_lifetime, DROP CONSTRAINT native_reauth_proof_state;
ALTER TABLE native_auth_transactions DROP COLUMN purpose, DROP COLUMN native_session_id, DROP COLUMN target_provider,
 DROP COLUMN target_identity_id, DROP COLUMN target_created_at, DROP COLUMN target_identity_hash, DROP COLUMN reauth_started_at,
 DROP COLUMN proof_verified_at, DROP COLUMN proof_expires_at, DROP COLUMN proof_hash, DROP COLUMN proof_consumed_at, DROP COLUMN retain_until;
CREATE INDEX native_auth_transactions_expiry ON native_auth_transactions (GREATEST(expires_at,COALESCE(code_expires_at,expires_at)));
