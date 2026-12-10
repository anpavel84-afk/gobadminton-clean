-- Native ADD only; historical browser rows keep their exact Origin/binding and wire contract.
ALTER TABLE email_auth_challenges ADD COLUMN transport text NOT NULL DEFAULT 'browser';
ALTER TABLE email_auth_challenges ADD COLUMN native_client_id text;
ALTER TABLE email_auth_challenges ALTER COLUMN origin DROP NOT NULL;
ALTER TABLE email_auth_challenges ADD CONSTRAINT email_auth_native_transport CHECK (
  (transport='browser' AND origin IS NOT NULL AND native_client_id IS NULL)
  OR (transport='native' AND purpose='link' AND origin IS NULL AND browser_binding_hash IS NULL
    AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL AND original_method_id IS NULL AND change_proof_id IS NULL
    AND native_client_id IS NOT NULL AND native_client_id ~ '^[A-Za-z0-9._-]{1,80}$'));
