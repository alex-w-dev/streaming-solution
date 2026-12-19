import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_DECAL_BYTES = 20 * 1024 * 1024;

export const CARRIER_POOL = [
  '05',
  '06',
  '07',
  '08',
  '09',
  '10',
  '11',
  '12',
  '13',
  '14',
  '15',
  '16',
  '17',
  '18',
  '19',
  '20',
].map(
  (num) =>
    `gui/maps/vehicles/decals/projection_decals/cool/projection_decal_${num}.dds`,
);

export type DecalEntity = {
  id: string;
  name: string;
  image: string;
  carrierTexture: string;
};

export type DecalPlacement = {
  decalId: string;
  slotId: number;
};

export type DecalsConfig = {
  enabled: boolean;
  size: number;
  decals: DecalEntity[];
  vehicles: Record<string, DecalPlacement[]>;
};

export type HangarSlot = {
  slotId: number;
  part: string;
  tags: string[];
};

export type HangarVehicle = {
  nation: string;
  tag: string;
  name: string;
  level?: number;
  slots: HangarSlot[];
};

export type HangarSnapshot = {
  current: { nation: string; tag: string; name: string; level?: number } | null;
  vehicles: HangarVehicle[];
  updatedAt: string;
};

const nationPattern = /^[a-z][a-z0-9_]{0,31}$/;
const tagPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const decalIdPattern = /^[a-z][a-z0-9_-]{0,47}$/;

export function defaultGameDir() {
  return process.env.WOT_GAME_DIR?.trim() || 'C:\\Games\\Tanki';
}

export function readClientVersion(gameDir: string) {
  const pathsXml = join(gameDir, 'paths.xml');
  if (existsSync(pathsXml)) {
    const text = readFileSync(pathsXml, 'utf8');
    const match =
      text.match(/\.\/res_mods\/([0-9]+(?:\.[0-9]+)*)/) ||
      text.match(/\.\/mods\/([0-9]+(?:\.[0-9]+)*)/);
    if (match?.[1]) return match[1];
  }
  const versionXml = join(gameDir, 'version.xml');
  if (existsSync(versionXml)) {
    const text = readFileSync(versionXml, 'utf8');
    const match = text.match(/([0-9]+(?:\.[0-9]+)*)/);
    if (match?.[1]) return match[1];
  }
  throw new Error('Не удалось прочитать версию клиента Мира танков');
}

export function decalsConfigDir(gameDir = defaultGameDir()) {
  return join(gameDir, 'mods', 'configs', 'streaming_decals');
}

export function decalsImagesDir(gameDir = defaultGameDir()) {
  return join(decalsConfigDir(gameDir), 'images');
}

export function resModsDir(gameDir = defaultGameDir(), version?: string) {
  return join(gameDir, 'res_mods', version || readClientVersion(gameDir));
}

export function hangarFallbackPath() {
  return join(
    process.env.LOCALAPPDATA ?? decalsConfigDir(),
    'streaming-solution',
    'hangar-decals.json',
  );
}

export function defaultDecalsConfig(): DecalsConfig {
  return {
    enabled: true,
    size: 512,
    decals: [
      {
        id: 'avatar',
        name: 'Аватар стрима',
        image: 'avatar.dds',
        carrierTexture: CARRIER_POOL[0],
      },
    ],
    vehicles: {},
  };
}

export function ensureDecalsDirs(gameDir = defaultGameDir()) {
  const configDir = decalsConfigDir(gameDir);
  const imagesDir = decalsImagesDir(gameDir);
  mkdirSync(imagesDir, { recursive: true });
  return { configDir, imagesDir };
}

export function isVehicleKey(nation: string, tag: string) {
  return nationPattern.test(nation) && tagPattern.test(tag);
}

export function vehicleKey(nation: string, tag: string) {
  return `${nation}:${tag}`;
}

export function isDecalId(value: string) {
  return decalIdPattern.test(value);
}

export function nextCarrier(used: Iterable<string>) {
  const taken = new Set(
    [...used].map((item) => item.replace(/\\/g, '/').toLowerCase()),
  );
  return (
    CARRIER_POOL.find((item) => !taken.has(item.toLowerCase())) ?? null
  );
}

export function nextDecalId(existing: Iterable<string>, name: string) {
  const taken = new Set(existing);
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const base = isDecalId(slug) ? slug : 'decal';
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}-${i}`.slice(0, 48);
    if (!taken.has(candidate) && isDecalId(candidate)) return candidate;
  }
  return `decal-${Date.now()}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function migrateLegacy(parsed: Record<string, unknown>): DecalsConfig | null {
  const slots = asRecord(parsed.slots);
  if (!slots) return null;
  const fallback = defaultDecalsConfig();
  const front = asRecord(slots.front);
  const image =
    typeof front?.image === 'string' && front.image.trim()
      ? 'avatar.dds'
      : fallback.decals[0].image;
  const carrier =
    typeof front?.carrierTexture === 'string' && front.carrierTexture.trim()
      ? front.carrierTexture.replace(/\\/g, '/')
      : fallback.decals[0].carrierTexture;
  return {
    enabled: parsed.enabled !== false,
    size: Number(parsed.size) > 0 ? Number(parsed.size) : 512,
    decals: [
      {
        id: 'avatar',
        name: 'Аватар стрима',
        image,
        carrierTexture: carrier,
      },
    ],
    vehicles: {},
  };
}

function parseDecals(value: unknown): DecalEntity[] {
  if (!Array.isArray(value)) return [];
  const result: DecalEntity[] = [];
  const usedIds = new Set<string>();
  const usedCarriers = new Set<string>();
  for (const item of value) {
    const row = asRecord(item);
    if (!row) continue;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    if (!isDecalId(id) || usedIds.has(id)) continue;
    const carrier =
      typeof row.carrierTexture === 'string'
        ? row.carrierTexture.replace(/\\/g, '/').trim()
        : '';
    const assigned = carrier || nextCarrier(usedCarriers);
    if (!assigned) continue;
    usedIds.add(id);
    usedCarriers.add(assigned.toLowerCase());
    result.push({
      id,
      name:
        typeof row.name === 'string' && row.name.trim()
          ? row.name.trim().slice(0, 80)
          : id,
      image:
        typeof row.image === 'string' && row.image.trim()
          ? row.image.trim()
          : `${id}.dds`,
      carrierTexture: assigned,
    });
  }
  return result;
}

function parseVehicles(value: unknown, decalIds: Set<string>) {
  const source = asRecord(value);
  const result: Record<string, DecalPlacement[]> = {};
  if (!source) return result;
  for (const [key, raw] of Object.entries(source)) {
    const [nation, tag] = key.split(':');
    if (!nation || !tag || !isVehicleKey(nation, tag) || !Array.isArray(raw))
      continue;
    const usedSlots = new Set<number>();
    const placements: DecalPlacement[] = [];
    for (const item of raw) {
      const row = asRecord(item);
      if (!row) continue;
      const decalId = typeof row.decalId === 'string' ? row.decalId.trim() : '';
      const slotId = Number(row.slotId);
      if (!decalIds.has(decalId) || !Number.isInteger(slotId) || slotId <= 0)
        continue;
      if (usedSlots.has(slotId)) continue;
      usedSlots.add(slotId);
      placements.push({ decalId, slotId });
    }
    if (placements.length) result[vehicleKey(nation, tag)] = placements;
  }
  return result;
}

export function normalizeDecalsConfig(parsed: unknown): DecalsConfig {
  const fallback = defaultDecalsConfig();
  const row = asRecord(parsed);
  if (!row) return fallback;
  if (!Array.isArray(row.decals)) {
    return migrateLegacy(row) ?? fallback;
  }
  const decals = parseDecals(row.decals);
  return {
    enabled: row.enabled !== false,
    size: Number(row.size) > 0 ? Number(row.size) : 512,
    decals: decals.length ? decals : fallback.decals,
    vehicles: parseVehicles(row.vehicles, new Set(decals.map((item) => item.id))),
  };
}

export function readDecalsConfig(gameDir = defaultGameDir()): DecalsConfig {
  const { configDir, imagesDir } = ensureDecalsDirs(gameDir);
  const path = join(configDir, 'config.json');
  const fallback = defaultDecalsConfig();
  if (!existsSync(path)) {
    writeFileSync(path, JSON.stringify(fallback, null, 2), 'utf8');
    return fallback;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    const config = normalizeDecalsConfig(parsed);
    const legacyFront = join(imagesDir, 'front.dds');
    const avatar = join(imagesDir, 'avatar.dds');
    if (existsSync(legacyFront) && !existsSync(avatar)) {
      writeFileSync(avatar, readFileSync(legacyFront));
      const previewSrc = join(imagesDir, 'front.png');
      const previewDst = join(imagesDir, 'avatar.png');
      if (existsSync(previewSrc) && !existsSync(previewDst))
        writeFileSync(previewDst, readFileSync(previewSrc));
    }
    const raw = asRecord(parsed);
    if (!raw || !Array.isArray(raw.decals) || raw.slots)
      writeDecalsConfig(config, gameDir);
    return config;
  } catch {
    return fallback;
  }
}

export function writeDecalsConfig(config: DecalsConfig, gameDir = defaultGameDir()) {
  const { configDir } = ensureDecalsDirs(gameDir);
  writeFileSync(
    join(configDir, 'config.json'),
    JSON.stringify(config, null, 2),
    'utf8',
  );
}

export function parseHangarSnapshot(body: unknown): HangarSnapshot {
  const row = asRecord(body);
  if (!row) throw new Error('Нужен JSON со снимком ангара');
  const vehiclesRaw = Array.isArray(row.vehicles) ? row.vehicles : [];
  const vehicles: HangarVehicle[] = [];
  for (const item of vehiclesRaw) {
    const vehicle = asRecord(item);
    if (!vehicle) continue;
    const nation =
      typeof vehicle.nation === 'string' ? vehicle.nation.trim() : '';
    const tag = typeof vehicle.tag === 'string' ? vehicle.tag.trim() : '';
    if (!isVehicleKey(nation, tag)) continue;
    const slots: HangarSlot[] = [];
    if (Array.isArray(vehicle.slots)) {
      for (const slotItem of vehicle.slots) {
        const slot = asRecord(slotItem);
        if (!slot) continue;
        const slotId = Number(slot.slotId);
        if (!Number.isInteger(slotId) || slotId <= 0) continue;
        const tags = Array.isArray(slot.tags)
          ? slot.tags
              .filter((tagValue): tagValue is string => typeof tagValue === 'string')
              .map((tagValue) => tagValue.trim().toLowerCase())
              .filter(Boolean)
              .slice(0, 16)
          : [];
        slots.push({
          slotId,
          part:
            typeof slot.part === 'string' && slot.part.trim()
              ? slot.part.trim().slice(0, 24)
              : 'hull',
          tags,
        });
      }
    }
    vehicles.push({
      nation,
      tag,
      name:
        typeof vehicle.name === 'string' && vehicle.name.trim()
          ? vehicle.name.trim().slice(0, 80)
          : tag,
      level:
        typeof vehicle.level === 'number' &&
        Number.isInteger(vehicle.level) &&
        vehicle.level >= 1 &&
        vehicle.level <= 11
          ? vehicle.level
          : undefined,
      slots,
    });
  }
  const currentRow = asRecord(row.current);
  let current: HangarSnapshot['current'] = null;
  if (currentRow) {
    const nation =
      typeof currentRow.nation === 'string' ? currentRow.nation.trim() : '';
    const tag = typeof currentRow.tag === 'string' ? currentRow.tag.trim() : '';
    if (isVehicleKey(nation, tag)) {
      current = {
        nation,
        tag,
        name:
          typeof currentRow.name === 'string' && currentRow.name.trim()
            ? currentRow.name.trim().slice(0, 80)
            : tag,
        level:
          typeof currentRow.level === 'number' &&
          Number.isInteger(currentRow.level)
            ? currentRow.level
            : undefined,
      };
    }
  }
  return {
    current,
    vehicles,
    updatedAt: new Date().toISOString(),
  };
}
