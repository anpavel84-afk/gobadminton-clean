import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { HealthController } from "../../src/health/health.controller";
import { loadEnv } from "../../src/config/env";
import { contractMeta } from "../../src/contract-meta";

describe("public meta native tuning", () => {
  it("adds only finite public config; existing metadata and old schema fields remain compatible", () => {
    for (const interval of [undefined, "30000"]) {
      const env = loadEnv({ NODE_ENV: "test", APP_ENV: "local", DATABASE_URL: "postgres://local:test@127.0.0.1/test", PUBLIC_API_ORIGIN: "http://127.0.0.1:3000", MOBILE_MESSAGES_INBOX_COUNTS_POLL_MS: interval });
      const meta = new HealthController(env, null as unknown as Pool).getMeta();
      expect(meta.nativeConfig).toEqual({ version: 1, messages: { inboxCountsPollMs: interval ? 30000 : 15000 } });
      const { nativeConfig: config, ...old } = meta;
      expect(Object.keys(config)).toEqual(["version", "messages"]);
      expect(old).toEqual({ service: env.SERVICE_NAME, apiVersion: contractMeta.version, appEnv: env.APP_ENV, nodeEnv: env.NODE_ENV, gitSha: env.GIT_SHA, publicOrigin: env.PUBLIC_API_ORIGIN, contract: contractMeta });
      expect(JSON.stringify(meta)).not.toContain(env.AUTH_PEPPER);
    }
    const spec = JSON.parse(readFileSync(new URL("../../../../packages/contracts/openapi.json", import.meta.url), "utf8"));
    const schema = spec.paths["/meta"].get.responses["200"].content["application/json"].schema;
    expect(schema.required).not.toContain("nativeConfig");
    expect(schema.properties.nativeConfig.properties.version.enum).toEqual([1]);
    expect(schema.properties.nativeConfig.properties.messages.properties.inboxCountsPollMs.enum).toEqual([15000, 30000]);
  });
});
