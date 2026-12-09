import type { Pool } from "pg";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  applyFutureGames,
  assertExistingFixtureIdentities,
  futureGameTitle,
  planFutureGames,
  type FutureGamesManifest,
  type FixtureGame,
  FIXTURE_PERSONAS,
  fixtureHostPublicContact,
  gameTitle,
  operationId,
  parseEnrichmentArgs,
  planGameSchedule,
  planPersonaActions,
  validateManifest,
  type EnrichmentManifest,
} from "../../src/database/dev-radar-fixture-enrichment";
import { DEV_MOSCOW_PEER_IDS } from "../../src/radar/dev-moscow-test";
import { MOSCOW_CITY_ID } from "../../src/venues/venues.service";

const asOf = "2026-10-30T00:00:00.000Z";
function manifest(overrides: Partial<EnrichmentManifest> = {}): EnrichmentManifest {
  return {
    asOf,
    operationKey: "radar398-enrich-v1",
    venueId: "a0000000-0000-4000-8000-000000000099",
    coverPaths: { courts: "/tmp/courts.jpg", gear: "/tmp/gear.jpg" },
    avatars: DEV_MOSCOW_PEER_IDS.map((userId, i) => ({
      userId,
      path: `/tmp/avatar-${i + 1}.png`,
      sha256: createHash("sha256").update(`avatar-${i + 1}`).digest("hex"),
    })),
    ...overrides,
  };
}

describe("dev radar fixture enrichment planning", () => {
  it("defaults dry-run and binds immutable --as-of to the manifest", () => {
    expect(parseEnrichmentArgs(["--manifest", "/m.json", "--as-of", asOf])).toEqual({
      apply: false,
      manifestPath: "/m.json",
      asOf,
    });
    expect(parseEnrichmentArgs(["--manifest", "/m.json", "--as-of", asOf, "--apply"]).apply).toBe(true);
    expect(() => parseEnrichmentArgs(["--manifest", "/m.json"])).toThrow(/INVALID_ARGUMENTS/);
    expect(() => validateManifest(manifest({ asOf: "2026-01-01T00:00:00.000Z" }), asOf)).toThrow(/AS_OF_MISMATCH/);
  });

  it("refuses foreign avatar identities and non-six manifests", () => {
    const foreign = manifest();
    foreign.avatars[0] = { ...foreign.avatars[0]!, userId: "d0f00001-0000-4000-8000-000000000001" };
    expect(() => validateManifest(foreign, asOf)).toThrow(/FOREIGN_AVATAR_IDENTITY/);
    expect(() => validateManifest(manifest({ avatars: manifest().avatars.slice(0, 5) }), asOf)).toThrow(/INVALID_AVATARS/);
  });

  it("plans only missing enrichment actions and keeps stable TEST titles", () => {
    expect(FIXTURE_PERSONAS).toHaveLength(6);
    expect(FIXTURE_PERSONAS.every((p) => p.displayName.startsWith("TEST · DEV Москва"))).toBe(true);
    expect(gameTitle(FIXTURE_PERSONAS[0]!, 1)).toBe("TEST · DEV Москва 1 · игра 1");
    const empty = planPersonaActions({
      persona: FIXTURE_PERSONAS[0]!,
      profile: {
        bio: null, city_id: null, area_key: null, level_id: null,
        directory_visible: false, avatar_key: null, cover_key: null, version: 1,
      },
      gameTitles: [],
    });
    expect(empty.actions).toEqual([
      "patch_profile", "set_visibility", "upload_avatar", "upload_cover", "create_game:1", "create_game:2",
    ]);
    const done = planPersonaActions({
      persona: FIXTURE_PERSONAS[0]!,
      profile: {
        bio: FIXTURE_PERSONAS[0]!.bio,
        city_id: MOSCOW_CITY_ID,
        area_key: FIXTURE_PERSONAS[0]!.areaKey,
        level_id: FIXTURE_PERSONAS[0]!.levelId,
        directory_visible: true,
        avatar_key: "a".repeat(64) + ".png",
        cover_key: "b".repeat(64) + ".png",
        version: 4,
      },
      gameTitles: [gameTitle(FIXTURE_PERSONAS[0]!, 1), gameTitle(FIXTURE_PERSONAS[0]!, 2)],
    });
    expect(done.actions).toEqual([]);
    expect(done.skipReasons).toEqual(expect.arrayContaining([
      "PROFILE_ALREADY_ENRICHED", "DIRECTORY_ALREADY_VISIBLE", "AVATAR_PRESENT", "COVER_PRESENT", "GAME_EXISTS:1", "GAME_EXISTS:2",
    ]));
  });

  it("binds operation keys and future game times to as-of", () => {
    const m = manifest();
    const a = operationId(m, DEV_MOSCOW_PEER_IDS[0]!, "profile");
    const b = operationId(m, DEV_MOSCOW_PEER_IDS[0]!, "profile");
    const c = operationId(m, DEV_MOSCOW_PEER_IDS[1]!, "profile");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    const schedule = planGameSchedule(asOf, 1, 1);
    expect(Date.parse(schedule.startsAt)).toBeGreaterThan(Date.parse(asOf));
    expect(Date.parse(schedule.endsAt)).toBeGreaterThan(Date.parse(schedule.startsAt));
    expect(Date.parse(schedule.deadlineAt)).toBeLessThanOrEqual(Date.parse(schedule.startsAt));
  });

  it("uses a truthful Russian fixture contact notice without fake phone/email/link", () => {
    const contact = fixtureHostPublicContact(3);
    expect(contact).toMatch(/фикстура DEV Москва 3/);
    expect(contact).toMatch(/контакт недоступен/i);
    expect(contact).not.toMatch(/@|https?:|\+\d|telegram:/i);
    expect(contact).not.toMatch(/fixture-no-contact/);
  });
});

const future: FutureGamesManifest = {
  mode: "future-games", batch: "2026-12-09-december", asOf: "2026-12-09T00:00:00.000Z",
  operationKey: "future398-v1", venueId: manifest().venueId,
};
const now = Date.parse(future.asOf);
function batchGames(status = "published"): FixtureGame[] {
  return planFutureGames(future, [], now).map((p, i) => ({
    id: `game-${i}`, created_by_user_id: p.userId, title: p.title, status, version: 1,
    venue_id: future.venueId, visibility: "public", starts_at: p.startsAt, ends_at: p.endsAt,
    application_deadline_at: p.deadlineAt,
  }));
}
function mockPool(rows: FixtureGame[]) {
  const query = vi.fn(async () => ({ rows }));
  const release = vi.fn();
  const client = { release, query: vi.fn(async (_sql: string, values: string[]) => ({ rows: [{
    display_name: FIXTURE_PERSONAS.find(p => p.userId === values[0])!.displayName,
    credentials: false, fixture: true, session_id: "fixture-session", public_player_id: "player", version: 1,
  }] })) };
  return { pool: { query, connect: vi.fn(async () => client) } as unknown as Pool, query, client };
}

describe("explicit future fixture games batch", () => {
  it("needs no media and binds a dated batch to exact as-of while leaving legacy validation intact", () => {
    expect(validateManifest(future, future.asOf)).toEqual(future);
    expect(() => validateManifest({ ...future, batch: "2026-11-09-wrong" }, future.asOf)).toThrow("INVALID_FUTURE_BATCH");
    expect(() => validateManifest({ ...future, avatars: [] }, future.asOf)).toThrow("INVALID_FUTURE_BATCH");
    expect(() => validateManifest({ ...future, mode: "other" }, future.asOf)).toThrow("INVALID_MANIFEST_MODE");
    expect(() => validateManifest({ asOf, operationKey: "old", venueId: future.venueId }, asOf)).toThrow("INVALID_COVER_PATHS");
  });

  it("creates nine future slots despite the nine old past titles, and changing operator key cannot duplicate them", () => {
    const old = batchGames().map((g, i) => ({ ...g,
      title: gameTitle(FIXTURE_PERSONAS.find(p => p.userId === g.created_by_user_id)!, i % 2 + 1),
      starts_at: asOf, ends_at: asOf, application_deadline_at: asOf,
    }));
    const plan = planFutureGames(future, old, now);
    expect(plan).toHaveLength(9);
    expect(plan.every(p => p.action === "create" && Date.parse(p.deadlineAt) > now)).toBe(true);
    expect(futureGameTitle(FIXTURE_PERSONAS[0]!, 1, future.batch)).toContain("партия 2026-12-09-december");
    const rekey = { ...future, operationKey: "different-key" };
    expect(operationId(rekey, DEV_MOSCOW_PEER_IDS[0]!, "game", "1")).toBe(operationId(future, DEV_MOSCOW_PEER_IDS[0]!, "game", "1"));
    expect(planFutureGames(rekey, batchGames(), now).every(p => p.action === "reuse")).toBe(true);
    expect(planFutureGames(future, batchGames(), now + 60 * 86400000).every(p => p.action === "reuse")).toBe(true);
  });

  it("holds a fresh overlapping batch, immutable schedule/venue changes, duplicates, terminal and expired missing slots", () => {
    const fresh = { ...future, batch: "2026-12-09-other" };
    expect(planFutureGames(fresh, batchGames(), now).every(p => p.reason === "OTHER_FUTURE_BATCH_EXISTS")).toBe(true);
    for (const change of [{ asOf: "2026-12-09T01:00:00.000Z" }, { venueId: "a0000000-0000-4000-8000-000000000098" }]) {
      expect(planFutureGames({ ...future, ...change }, batchGames(), now).every(p => p.reason === "IMMUTABLE_BATCH_MISMATCH")).toBe(true);
    }
    expect(planFutureGames(future, [...batchGames(), batchGames()[0]!], now)[0]?.reason).toBe("DUPLICATE_BATCH_SLOT");
    expect(planFutureGames(future, batchGames("cancelled"), now).every(p => p.reason === "BATCH_SLOT_TERMINAL")).toBe(true);
    expect(planFutureGames(future, [], now + 60 * 86400000).every(p => p.reason === "BATCH_SLOT_NO_LONGER_FUTURE")).toBe(true);
    expect(() => planFutureGames(future, [{ ...batchGames()[0]!, created_by_user_id: "foreign" }], now)).toThrow("FOREIGN_GAME_IDENTITY");
  });

  it("requires all six pre-existing non-login fixture identities before lifecycle renewal", async () => {
    const { client } = mockPool([]);
    await assertExistingFixtureIdentities(client as never);
    expect(client.query).toHaveBeenCalledTimes(6);
    client.query.mockResolvedValueOnce({ rows: [] });
    await expect(assertExistingFixtureIdentities(client as never)).rejects.toThrow("EXISTING_FIXTURE_IDENTITY_REQUIRED");
    for (const changed of [{ credentials: true }, { fixture: false }, { display_name: "real-person" }]) {
      client.query.mockResolvedValueOnce({ rows: [{ display_name: FIXTURE_PERSONAS[0]!.displayName, credentials: false, fixture: true, session_id: "", public_player_id: "", version: 1, ...changed }] });
      await expect(assertExistingFixtureIdentities(client as never)).rejects.toThrow("FIXTURE_IDENTITY_COLLISION");
    }
  });

  it("reconciles an existing draft and reuses published games without creating or touching old games", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const rows = batchGames(); rows[0]!.status = "draft";
      const { pool, client } = mockPool(rows);
      const games = { createDraft: vi.fn(), publish: vi.fn(async () => ({ body: { id: rows[0]!.id, version: 2, status: "published" } })) };
      await applyFutureGames(pool, games, future, vi.fn());
      expect(games.createDraft).not.toHaveBeenCalled();
      expect(games.publish).toHaveBeenCalledExactlyOnceWith(rows[0]!.created_by_user_id, "fixture-session", rows[0]!.id,
        operationId(future, rows[0]!.created_by_user_id, "publish", "1"), 1);
      expect(client.release).toHaveBeenCalledOnce();
    } finally { vi.restoreAllMocks(); }
  });

  it("stops after unknown create/publish and same-batch readback recovers without a duplicate create", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const unknown = new Error("connection lost after commit");
      const { pool } = mockPool([]);
      const emit = vi.fn();
      const games = { createDraft: vi.fn(async () => { throw unknown; }), publish: vi.fn() };
      await expect(applyFutureGames(pool, games, future, emit)).rejects.toBe(unknown);
      expect(games.createDraft).toHaveBeenCalledOnce(); expect(games.publish).not.toHaveBeenCalled();
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ blocker: "STOPPED_RECONCILE_BEFORE_RETRY" }));
      const rows = batchGames(); rows[0]!.status = "draft";
      const partial = mockPool(rows);
      const publish = vi.fn(async () => { throw unknown; });
      await expect(applyFutureGames(partial.pool, { createDraft: games.createDraft, publish }, future, vi.fn())).rejects.toBe(unknown);
      expect(games.createDraft).toHaveBeenCalledOnce(); expect(publish).toHaveBeenCalledOnce();
      rows[0]!.status = "published";
      await applyFutureGames(partial.pool, { createDraft: games.createDraft, publish }, future, vi.fn());
      expect(games.createDraft).toHaveBeenCalledOnce(); expect(publish).toHaveBeenCalledOnce();
      const held = mockPool([{ ...rows[0]!, title: "TEST · DEV Москва 1 · игра 1 · партия other" }]);
      await expect(applyFutureGames(held.pool, { createDraft: games.createDraft, publish }, future, vi.fn())).rejects.toThrow("FUTURE_BATCH_HOLD");
      expect(games.createDraft).toHaveBeenCalledOnce(); expect(publish).toHaveBeenCalledOnce();
    } finally { vi.restoreAllMocks(); }
  });
});
