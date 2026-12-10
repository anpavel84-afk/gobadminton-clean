-- Never relabel native authority or discard replay-sensitive receipts/verified methods.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM email_auth_challenges WHERE transport='native') OR EXISTS(
   SELECT 1 FROM idempotency_records WHERE operation IN ('identity.email.native.issue','identity.email.native.resend','identity.email.native.verify')
   AND (reservation_state<>'completed' OR expires_at>clock_timestamp())) THEN
   RAISE EXCEPTION 'native email link state prevents rollback0075';
 END IF;
END $$;
ALTER TABLE email_auth_challenges DROP CONSTRAINT email_auth_native_transport;
ALTER TABLE email_auth_challenges ALTER COLUMN origin SET NOT NULL;
ALTER TABLE email_auth_challenges DROP COLUMN native_client_id;
ALTER TABLE email_auth_challenges DROP COLUMN transport;
