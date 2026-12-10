import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
const run=process.env.RUN_DB_INTEGRATION==="1"?describe:describe.skip;
run("E1/E3 additive upgrade from current 0024",()=>{
  it("backfills session freshness, preserves OAuth metadata, enforces active uniqueness and purpose constraints",async()=>{
    // Separate schema on the assigned disposable database, never existing/live data.
    const pool=new Pool({connectionString:process.env.DATABASE_URL});const client=await pool.connect();
    const schema=`e1_upgrade_${Date.now()}`;
    try {
      await client.query(`CREATE SCHEMA ${schema}`);await client.query(`SET search_path TO ${schema},public`);
      await client.query("CREATE EXTENSION IF NOT EXISTS postgis SCHEMA public");
      const root=path.resolve(__dirname,"../../migrations");
      for(const f of readdirSync(root).filter(f=>f.endsWith('.sql')&&f<'0025').sort()) await client.query(readFileSync(path.join(root,f),'utf8'));
      const user=(await client.query<{id:string}>("INSERT INTO users(display_name) VALUES('Upgrade synthetic') RETURNING id")).rows[0]!.id;
      await client.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject,email) VALUES($1,'vk','upgrade','synthetic','same@example.test')",[user]);
      const session=(await client.query<{id:string}>("INSERT INTO app_sessions(user_id,session_hash,csrf_ciphertext,expires_at,created_at) VALUES($1,'upgrade-hash','sealed',now()+interval '1 day',now()-interval '1 hour') RETURNING id",[user])).rows[0]!.id;
      await client.query(readFileSync(path.join(root,'0025_email_auth_foundation.sql'),'utf8'));
      await client.query(readFileSync(path.join(root,'0026_email_auth_method_changes.sql'),'utf8'));
      expect((await client.query("SELECT authenticated_at=created_at AS same FROM app_sessions WHERE id=$1",[session])).rows[0]!.same).toBe(true);
      expect((await client.query("SELECT * FROM email_auth_methods")).rows).toHaveLength(0);
      await client.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,'one@example.test','One@example.test')",[user]);
      await expect(client.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,'two@example.test','two@example.test')",[user])).rejects.toMatchObject({code:'23505'});
      const other=(await client.query<{id:string}>("INSERT INTO users DEFAULT VALUES RETURNING id")).rows[0]!.id;
      await expect(client.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,'one@example.test','one@example.test')",[other])).rejects.toMatchObject({code:'23505'});
      await expect(client.query("INSERT INTO email_auth_challenges(purpose,email_canonical,email_display,origin,return_path,code_hash,expires_at,resend_after) VALUES('link','x@example.test','x@example.test','http://localhost','/','hash',now(),now())")).rejects.toMatchObject({code:'23514'});
      await client.query("UPDATE email_auth_methods SET status='revoked',revoked_at=now() WHERE user_id=$1",[user]);
      await client.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,'one@example.test','one@example.test')",[other]);
      expect((await client.query("SELECT email FROM external_identities WHERE user_id=$1",[user])).rows[0]!.email).toBe('same@example.test');
    } finally {await client.query("RESET search_path");await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);client.release();await pool.end();}
  });
});


run("0075 native email ADD transport upgrade and guarded rollback",()=>{
  it("backfills real pre0075 browser rows, rejects cross-transport authority, preserves methods through rollback/reforward",async()=>{
    const pool=new Pool({connectionString:process.env.DATABASE_URL}),client=await pool.connect(),schema=`native_email_upgrade_${Date.now()}`;
    const root=path.resolve(__dirname,"../../migrations");
    try {
      await client.query(`CREATE SCHEMA ${schema}`);await client.query(`SET search_path TO ${schema},public`);
      // Clone actual current table constraints, then restore the exact pre0075 columns.
      await client.query("CREATE TABLE email_auth_challenges (LIKE public.email_auth_challenges INCLUDING ALL); CREATE TABLE idempotency_records (LIKE public.idempotency_records INCLUDING ALL); CREATE TABLE email_auth_methods (LIKE public.email_auth_methods INCLUDING ALL)");
      await client.query("ALTER TABLE email_auth_challenges DROP CONSTRAINT email_auth_native_transport; ALTER TABLE email_auth_challenges DROP COLUMN transport; ALTER TABLE email_auth_challenges DROP COLUMN native_client_id; ALTER TABLE email_auth_challenges ALTER COLUMN origin SET NOT NULL");
      const old=(await client.query("INSERT INTO email_auth_challenges(purpose,email_canonical,email_display,origin,browser_binding_hash,return_path,code_hash,expires_at,resend_after) VALUES('login_signup','old@example.test','Old@example.test','http://127.0.0.1:3001','synthetic-binding','/','synthetic-code-hash',now()+interval '10 minutes',now()) RETURNING id")).rows[0].id;
      const user='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222';
      await client.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,'existing@example.test','Existing@example.test')",[user]);
      const forward=readFileSync(path.join(root,'0075_native_email_link.sql'),'utf8'),rollback=readFileSync(path.join(root,'rollback/0075_native_email_link.sql'),'utf8');await client.query(forward);
      expect((await client.query("SELECT transport,native_client_id,origin,browser_binding_hash FROM email_auth_challenges WHERE id=$1",[old])).rows[0]).toEqual({transport:'browser',native_client_id:null,origin:'http://127.0.0.1:3001',browser_binding_hash:'synthetic-binding'});
      for(const [purpose,origin,binding,clientId] of [['login_signup',null,'binding','native.test'],['link','http://127.0.0.1',null,'native.test'],['link',null,null,'bad client']] ){
        await expect(client.query("INSERT INTO email_auth_challenges(purpose,email_canonical,email_display,origin,browser_binding_hash,bound_user_id,bound_session_id,return_path,code_hash,expires_at,resend_after,transport,native_client_id) VALUES($1,'new@example.test','new@example.test',$2,$3,$4,$5,'/','hash',now()+interval '10 minutes',now(),'native',$6)",[purpose,origin,binding,purpose==='link'?user:null,purpose==='link'?session:null,clientId])).rejects.toMatchObject({code:'23514'});
      }
      const native=(await client.query("INSERT INTO email_auth_challenges(purpose,email_canonical,email_display,origin,bound_user_id,bound_session_id,return_path,code_hash,expires_at,resend_after,transport,native_client_id) VALUES('link','new@example.test','new@example.test',NULL,$1,$2,'/','hash',now()+interval '10 minutes',now(),'native','native.test') RETURNING id",[user,session])).rows[0].id;
      await expect(client.query(rollback)).rejects.toThrow('native email link state prevents rollback0075');await client.query("DELETE FROM email_auth_challenges WHERE id=$1",[native]);
      await client.query("INSERT INTO idempotency_records(actor_id,operation,key_hash,request_hash,status_code,response_body,expires_at,reservation_state) VALUES($1,'identity.email.native.verify','key-hash','request-hash',200,'{}',now()+interval '1 day','completed')",[user]);await expect(client.query(rollback)).rejects.toThrow('native email link state prevents rollback0075');await client.query("DELETE FROM idempotency_records");
      await client.query(rollback);expect((await client.query("SELECT origin FROM email_auth_challenges WHERE id=$1",[old])).rows[0].origin).toBe('http://127.0.0.1:3001');await client.query(forward);expect((await client.query("SELECT transport FROM email_auth_challenges WHERE id=$1",[old])).rows[0].transport).toBe('browser');expect((await client.query("SELECT email_canonical FROM email_auth_methods")).rows).toEqual([{email_canonical:'existing@example.test'}]);
    } finally {await client.query('RESET search_path');await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);client.release();await pool.end();}
  });
});
