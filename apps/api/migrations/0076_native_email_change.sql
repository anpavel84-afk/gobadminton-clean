-- Reuse0026 current/new proof FK+one-use index; browser and nativeADD authority stay distinct.
ALTER TABLE email_auth_challenges DROP CONSTRAINT email_auth_native_transport;
ALTER TABLE email_auth_challenges ADD CONSTRAINT email_auth_native_transport CHECK (
  (transport='browser' AND origin IS NOT NULL AND native_client_id IS NULL)
  OR (transport='native' AND origin IS NULL AND browser_binding_hash IS NULL
    AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL
    AND native_client_id IS NOT NULL AND native_client_id ~ '^[A-Za-z0-9._-]{1,80}$'
    AND ((purpose='link' AND original_method_id IS NULL AND change_proof_id IS NULL)
      OR (purpose='change_current' AND original_method_id IS NOT NULL AND change_proof_id IS NULL)
      OR (purpose='change' AND original_method_id IS NOT NULL AND change_proof_id IS NOT NULL))));
