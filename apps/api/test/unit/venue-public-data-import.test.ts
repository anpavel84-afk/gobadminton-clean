import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  planPublicDataIdentityCollision,
  planPublicDataReplay,
  planPublicDataRow,
  planPublicDataVersion,
  publicDataDigest,
  publicDataKeyHash,
  publicDataPatchFingerprint,
  resolvePublicDataIdentity,
  validatePublicDataManifest,
} from "../../src/venues/venue-public-data-import";
import { guardImportEnv, main, readBatchFile } from "../../src/database/import-venue-covers";
import { publicDataTextCandidates } from "../../src/venues/venue-import-moderation";
import { venueDedupeKey } from "../../src/venues/venue-normalize";

function contacts() {
  return {
    phone: "+7 999 000-00-00",
    website: "https://example.com/club",
    messengers: [{ kind: "telegram" as const, url: "https://t.me/club" }],
  };
}

function fixture(overrides: Record<string, unknown> = {}) {
  const venueId = randomUUID();
  const item = {
    venueId,
    expectedVersion: 1,
    expectedName: "Synthetic Hall",
    expectedAddress: "Synthetic Address 1",
    publicContacts: contacts(),
    sources: [{
      url: "https://example.com/source",
      checkedAt: "2026-10-27T12:00:00.000Z",
      note: "official site contacts",
    }],
    ...overrides,
  };
  return {
    schema: "VENUE_PUBLIC_DATA_BATCH_V1" as const,
    batch: "reviewed-public-1",
    count: 1,
    items: [item],
  };
}

describe("venue public data batch validation", () => {
  it("accepts contacts/profile patches and stable digests", () => {
    const raw = fixture({
      profile: { courtCount: 4, amenities: { parking: true, showers: null } },
    });
    const parsed = validatePublicDataManifest(raw);
    expect(parsed.count).toBe(1);
    expect(publicDataKeyHash(parsed.batch, parsed.items[0]!.venueId)).toMatch(/^[a-f0-9]{64}$/);
    expect(publicDataPatchFingerprint(parsed.items[0]!)).toMatch(/^[a-f0-9]{64}$/);
    expect(publicDataDigest(parsed)).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    { extra: true },
    { schema: "wrong" },
    { batch: "INVALID" },
    { count: 0 },
  ])("rejects invalid root %j", (patch) => {
    expect(() => validatePublicDataManifest({ ...fixture(), ...patch })).toThrow();
  });

  it("rejects unknown private/lifecycle/cover fields and missing patch", () => {
    const base = fixture();
    for (const patch of [
      { contact_phone: "+7000" },
      { contact_website: "https://private.invalid" },
      { booking_note: "secret" },
      { lifecycle_state: "verified" },
      { cover_key: "x" },
    ]) {
      expect(() => validatePublicDataManifest({
        ...base,
        items: [{ ...base.items[0]!, ...patch }],
      })).toThrow();
    }
    const withoutPatch: Record<string, unknown> = { ...base.items[0]! };
    delete withoutPatch.publicContacts;
    expect(() => validatePublicDataManifest({
      ...base,
      items: [withoutPatch],
    })).toThrow();
  });

  it("moderates only supplied changed public name/address/description", () => {
    const row = { name: "Synthetic Hall", address: "Synthetic Address 1", public_description: "Old description" };
    const item = validatePublicDataManifest(fixture({
      identity: { name: "Corrected Hall", address: "Corrected Address 2" },
      profile: { courtCount: 2, amenities: { parking: false, showers: false }, description: "New description" },
    })).items[0]!;
    expect(publicDataTextCandidates(row, item)).toEqual([
      { surface: "venue_name", text: "Corrected Hall", fieldId: "identity.name" },
      { surface: "venue_address", text: "Corrected Address 2", fieldId: "identity.address" },
      { surface: "venue_description", text: "New description", fieldId: "profile.description" },
    ]);
    expect(publicDataTextCandidates(row, validatePublicDataManifest(fixture({
      identity: { name: row.name, address: row.address },
      profile: { courtCount: 2, amenities: { parking: false, showers: false }, description: row.public_description },
    })).items[0]!)).toEqual([]);
    expect(publicDataTextCandidates(row, validatePublicDataManifest(fixture()).items[0]!)).toEqual([]);
    expect(publicDataTextCandidates(row, { ...item, identity: { address: row.address }, profile: null })).toEqual([]);
    expect(publicDataTextCandidates(row, { ...item, identity: { name: "Corrected Hall" }, profile: undefined }))
      .toEqual([{ surface: "venue_name", text: "Corrected Hall", fieldId: "identity.name" }]);
  });

  it("accepts identity-only name/address patch; empty identity and extras fail", () => {
    const renameRaw = fixture({ identity: { name: "Corrected Hall" } });
    delete (renameRaw.items[0] as { publicContacts?: unknown }).publicContacts;
    const renamed = validatePublicDataManifest(renameRaw);
    expect(renamed.items[0]!.identity).toEqual({ name: "Corrected Hall" });
    expect(renamed.items[0]!.publicContacts).toBeUndefined();

    const moveRaw = fixture({ identity: { address: "Corrected Address 2" } });
    delete (moveRaw.items[0] as { publicContacts?: unknown }).publicContacts;
    const moved = validatePublicDataManifest(moveRaw);
    expect(moved.items[0]!.identity).toEqual({ address: "Corrected Address 2" });

    const emptyRaw = fixture({ identity: {} });
    delete (emptyRaw.items[0] as { publicContacts?: unknown }).publicContacts;
    expect(() => validatePublicDataManifest(emptyRaw)).toThrow();
    expect(() => validatePublicDataManifest(fixture({
      identity: { name: "X", cityId: randomUUID() },
    }))).toThrow();
  });

  it("omitted identity keeps legacy fingerprint; identity patch changes it", () => {
    const legacy = validatePublicDataManifest(fixture()).items[0]!;
    const legacyFp = publicDataPatchFingerprint(legacy);
    const again = validatePublicDataManifest(fixture({
      venueId: legacy.venueId,
      publicContacts: legacy.publicContacts,
      sources: legacy.sources,
    })).items[0]!;
    expect(publicDataPatchFingerprint(again)).toBe(legacyFp);
    const withIdentity = validatePublicDataManifest(fixture({
      venueId: legacy.venueId,
      publicContacts: legacy.publicContacts,
      sources: legacy.sources,
      identity: { name: "PushkaBadm" },
    })).items[0]!;
    expect(publicDataPatchFingerprint(withIdentity)).not.toBe(legacyFp);
  });

  it("resolves identity patch preserving discriminator and refuses foreign key claim", () => {
    const cityId = randomUUID();
    const resolved = resolvePublicDataIdentity({
      name: "PushkaBadm",
      address: "ул. Оптиков, 4",
      city_id: cityId,
      identity_discriminator: "hall:2",
    }, { name: "ЦЕХ №1 «Старая деревня»" });
    expect(resolved.name).toBe("ЦЕХ №1 «Старая деревня»");
    expect(resolved.address).toBe("ул. Оптиков, 4");
    expect(resolved.identityDiscriminator).toBe("hall:2");
    expect(resolved.dedupeKey).toBe(venueDedupeKey({
      cityId,
      normalizedName: resolved.normalizedName,
      normalizedAddress: resolved.normalizedAddress,
      identityDiscriminator: "hall:2",
    }));
    const other = randomUUID();
    expect(planPublicDataIdentityCollision(other, randomUUID()).reason).toBe("VENUE_IDENTITY_CONFLICT");
    expect(planPublicDataIdentityCollision(other, other).action).toBe("READY");
    expect(planPublicDataIdentityCollision(undefined, other).action).toBe("READY");
  });

  it("replay matches post-patch identity without requiring old expectedName", () => {
    const item = validatePublicDataManifest(fixture({
      identity: { name: "Corrected Hall" },
    })).items[0]!;
    const fingerprint = publicDataPatchFingerprint(item);
    const row = {
      name: "Corrected Hall",
      address: item.expectedAddress,
      lifecycle_state: "verified",
      version: 2,
      canonical_venue_id: null as string | null,
      city_id: randomUUID(),
      identity_discriminator: "",
      public_contacts: item.publicContacts,
      court_count: null,
      amenity_parking: null,
      amenity_showers: null,
      public_description: null,
    };
    expect(planPublicDataReplay(row, fingerprint, {
      fingerprint,
      identity: { name: "Corrected Hall" },
      publicContacts: item.publicContacts ?? null,
      sources: item.sources,
    }).action).toBe("SKIPPED");
    expect(planPublicDataReplay({ ...row, name: "Drifted" }, fingerprint, {
      fingerprint,
      identity: { name: "Corrected Hall" },
      publicContacts: item.publicContacts ?? null,
      sources: item.sources,
    }).reason).toBe("PUBLIC_DATA_DRIFT");
  });

  it("rejects duplicates, empty sources and bad source URLs", () => {
    const raw = fixture();
    const first = raw.items[0]!;
    expect(() => validatePublicDataManifest({
      ...raw,
      count: 2,
      items: [first, { ...first, expectedVersion: 2 }],
    })).toThrow();
    expect(() => validatePublicDataManifest({
      ...raw,
      items: [{ ...first, sources: [] }],
    })).toThrow();
    expect(() => validatePublicDataManifest({
      ...raw,
      items: [{
        ...first,
        sources: [{ url: "not-a-url", checkedAt: "2026-10-27T12:00:00.000Z", note: "x" }],
      }],
    })).toThrow();
  });

  it("allows explicit null clears and rejects file/symlink escapes for the CLI adapter", async () => {
    const cleared = fixture({ publicContacts: null, profile: null });
    expect(validatePublicDataManifest(cleared).items[0]!.publicContacts).toBeNull();
    const dir = await mkdtemp(path.join(tmpdir(), "public-data-unit-"));
    try {
      await writeFile(path.join(dir, "batch.json"), JSON.stringify(fixture()));
      expect(JSON.parse((await readBatchFile(dir, "batch.json", 256 * 1024)).toString("utf8")).schema)
        .toBe("VENUE_PUBLIC_DATA_BATCH_V1");
      await symlink(path.join(dir, "batch.json"), path.join(dir, "link.json"));
      await expect(readBatchFile(dir, "link.json", 256 * 1024)).rejects.toThrow();
      await expect(readBatchFile(dir, "../batch.json", 100)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("plans identity, version and replay outcomes", () => {
    const item = validatePublicDataManifest(fixture()).items[0]!;
    const row = {
      name: item.expectedName,
      address: item.expectedAddress,
      lifecycle_state: "verified",
      version: 1,
      canonical_venue_id: null as string | null,
      city_id: randomUUID(),
      identity_discriminator: "",
      public_contacts: item.publicContacts,
      court_count: null,
      amenity_parking: null,
      amenity_showers: null,
      public_description: null,
    };
    expect(planPublicDataRow(undefined, item).action).toBe("FAILED");
    expect(planPublicDataRow({ ...row, lifecycle_state: "retired" }, item).action).toBe("SKIPPED");
    expect(planPublicDataRow({ ...row, name: "Other" }, item).reason).toBe("VENUE_IDENTITY_MISMATCH");
    expect(planPublicDataVersion({ ...row, version: 2 }, item).reason).toBe("VENUE_VERSION_CONFLICT");
    const fingerprint = publicDataPatchFingerprint(item);
    expect(planPublicDataReplay(row, fingerprint, {
      fingerprint,
      publicContacts: item.publicContacts ?? null,
      sources: item.sources,
    }).action).toBe("SKIPPED");
    expect(planPublicDataReplay(row, fingerprint, {
      fingerprint: "0".repeat(64),
      publicContacts: item.publicContacts ?? null,
      sources: item.sources,
    }).reason).toBe("PUBLIC_DATA_CONFLICT");
    expect(planPublicDataReplay({ ...row, public_contacts: null }, fingerprint, {
      fingerprint,
      publicContacts: item.publicContacts ?? null,
      sources: item.sources,
    }).reason).toBe("PUBLIC_DATA_DRIFT");
  });

  it("fingerprints complete item; source-only and version-only changes conflict", () => {
    const item = validatePublicDataManifest(fixture()).items[0]!;
    const baseFp = publicDataPatchFingerprint(item);
    const sourceOnly = validatePublicDataManifest(fixture({
      venueId: item.venueId,
      sources: [{
        url: "https://example.com/other-source",
        checkedAt: "2026-10-27T12:00:00.000Z",
        note: "alternate public page",
      }],
    })).items[0]!;
    const versionOnly = validatePublicDataManifest(fixture({
      venueId: item.venueId,
      expectedVersion: 2,
    })).items[0]!;
    expect(publicDataPatchFingerprint(sourceOnly)).not.toBe(baseFp);
    expect(publicDataPatchFingerprint(versionOnly)).not.toBe(baseFp);
    const row = {
      name: item.expectedName,
      address: item.expectedAddress,
      lifecycle_state: "verified",
      version: 2,
      canonical_venue_id: null as string | null,
      city_id: randomUUID(),
      identity_discriminator: "",
      public_contacts: item.publicContacts,
      court_count: null,
      amenity_parking: null,
      amenity_showers: null,
      public_description: null,
    };
    const receipt = {
      fingerprint: baseFp,
      publicContacts: item.publicContacts ?? null,
      sources: item.sources,
    };
    expect(planPublicDataReplay(row, publicDataPatchFingerprint(sourceOnly), receipt).reason)
      .toBe("PUBLIC_DATA_CONFLICT");
    expect(planPublicDataReplay(row, publicDataPatchFingerprint(versionOnly), receipt).reason)
      .toBe("PUBLIC_DATA_CONFLICT");
    expect(planPublicDataReplay(row, baseFp, receipt).action).toBe("SKIPPED");
  });

  it("CLI refuses unsafe environment before loading files or connecting", async () => {
    const safe = {
      APP_ENV: "stage",
      PUBLIC_WEB_ORIGIN: "https://dev.gobadminton.ru",
      AVATAR_MEDIA_ROOT: "/synthetic",
      CONTENT_MODERATION_PROVIDER: "openai",
    };
    expect(() => guardImportEnv(safe)).not.toThrow();
    for (const patch of [
      { APP_ENV: "prod" },
      { PUBLIC_WEB_ORIGIN: "https://gobadminton.ru" },
      { AVATAR_MEDIA_ROOT: "" },
      { CONTENT_MODERATION_PROVIDER: "fake" },
    ]) {
      await expect(main(["--public-data"], { ...safe, ...patch })).rejects.toThrow("IMPORT_ENV_REFUSED");
    }
  });
});
