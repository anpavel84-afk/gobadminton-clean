-- Never relabel native proof authority or discard replay-sensitive receipts.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM email_auth_challenges WHERE transport='native' AND purpose IN ('change_current','change')) OR EXISTS(
   SELECT 1 FROM idempotency_records WHERE operation IN ('identity.email.native.change_current.issue','identity.email.native.change_current.resend','identity.email.native.change_current.verify','identity.email.native.change.issue','identity.email.native.change.resend','identity.email.native.change.verify')
   AND (reservation_state<>'completed' OR expires_at>clock_timestamp())) THEN
   RAISE EXCEPTION 'native email change state prevents rollback0076';
 END IF;
END $$;
ALTER TABLE email_auth_challenges DROP CONSTRAINT email_auth_native_transport;
ALTER TABLE email_auth_challenges ADD CONSTRAINT email_auth_native_transport CHECK (
  (transport='browser' AND origin IS NOT NULL AND native_client_id IS NULL)
  OR (transport='native' AND purpose='link' AND origin IS NULL AND browser_binding_hash IS NULL
    AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL AND original_method_id IS NULL AND change_proof_id IS NULL
    AND native_client_id IS NOT NULL AND native_client_id ~ '^[A-Za-z0-9._-]{1,80}$'));
