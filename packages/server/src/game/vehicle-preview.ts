import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { defaultGameDir, isVehicleKey } from './decals';
import {
  child,
  children,
  textOf,
  unpackXml,
  type XmlNode,
} from './packed-xml';
import { readZipEntry } from './zip-entry';

const MODEL_HOST =
  'https://raw.githubusercontent.com/unicum-gg/wot.models/Lesta';

const NATION_FOLDERS: Record<string, string> = {
  usa: 'american',
  uk: 'british',
  ussr: 'russian',
  germany: 'german',
  france: 'french',
  china: 'chinese',
  japan: 'japan',
  czech: 'czech',
  poland: 'poland',
  sweden: 'sweden',
  italy: 'italy',
  intunion: 'intunion',
};

export type PreviewSlot = {
  slotId: number;
  part: string;
  tags: string[];
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
};

export type PreviewPiece = {
  name: string;
  file: string;
  offset: [number, number, number];
};

export type VehiclePreview = {
  nation: string;
  tag: string;
  modelPath: string;
  pieces: PreviewPiece[];
  slots: PreviewSlot[];
};

type Vec3 = [number, number, number];

function dataDir() {
  return resolve(process.env.STREAMING_DATA_DIR ?? '.streaming-data');
}

function cacheDir() {
  const directory = join(dataDir(), 'vehicle-models');
  mkdirSync(directory, { recursive: true });
  return directory;
}

function parseVec3(value: string): Vec3 | null {
  const parts = value
    .trim()
    .split(/\s+/)
    .map((item) => Number(item));
  if (parts.length < 3 || parts.some((item) => !Number.isFinite(item)))
    return null;
  return [parts[0], parts[1], parts[2]];
}

function add(left: Vec3, right: Vec3): Vec3 {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}

function mirrorX(value: Vec3): Vec3 {
  return [-value[0], value[1], value[2]];
}

function hidden(slot: XmlNode) {
  const value = textOf(child(slot, 'hiddenForUser')).toLowerCase();
  return value === '1' || value === 'true';
}

function readSlots(node: XmlNode | null, part: string): PreviewSlot[] {
  const slots: PreviewSlot[] = [];
  for (const slot of children(child(node, 'customizationSlots'), 'slot')) {
    if (textOf(child(slot, 'slotType')) !== 'projectionDecal') continue;
    if (hidden(slot)) continue;
    const slotId = Number(textOf(child(slot, 'slotId')));
    const position = parseVec3(textOf(child(slot, 'position')));
    const rotation = parseVec3(textOf(child(slot, 'rotation'))) ?? [0, 0, 0];
    const scale = parseVec3(textOf(child(slot, 'scale'))) ?? [1, 1, 1];
    if (!Number.isInteger(slotId) || slotId <= 0 || !position) continue;
    slots.push({
      slotId,
      part,
      tags: textOf(child(slot, 'tags'))
        .split(/\s+/)
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
      position: mirrorX(position),
      rotation,
      scale: [Math.abs(scale[0]), Math.abs(scale[1]), Math.abs(scale[2])],
    });
  }
  return slots;
}

function slotIds(slots: PreviewSlot[]) {
  return new Set(slots.map((item) => item.slotId));
}

function sameIds(left: Set<number>, right: Set<number>) {
  if (left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
}

async function readVehicleXml(nation: string, tag: string) {
  const pkg = join(defaultGameDir(), 'res', 'packages', 'scripts.pkg');
  if (!existsSync(pkg)) throw new Error('Не найден scripts.pkg клиента');
  const data = await readZipEntry(
    pkg,
    `scripts/item_defs/vehicles/${nation}/${tag}.xml`,
  );
  if (!data?.length) throw new Error('В клиенте нет описания этого танка');
  return unpackXml(data);
}

function firstChassis(root: XmlNode) {
  const chassis = child(root, 'chassis');
  return chassis?.children[0] ?? null;
}

function pickModules(root: XmlNode, wanted: Set<number> | null) {
  const hullSlots = readSlots(child(root, 'hull'), 'hull');
  const chassisSlots = readSlots(firstChassis(root), 'chassis');
  const turrets = child(root, 'turrets0')?.children ?? [];
  let best:
    | {
        turret: XmlNode;
        gun: XmlNode;
        slots: PreviewSlot[];
        score: number;
      }
    | undefined;
  for (const turret of turrets) {
    const turretSlots = readSlots(turret, 'turret');
    const guns = child(turret, 'guns')?.children ?? [];
    for (const gun of guns) {
      const slots = [
        ...chassisSlots,
        ...hullSlots,
        ...turretSlots,
        ...readSlots(gun, 'gun'),
      ];
      const ids = slotIds(slots);
      let score = 0;
      if (wanted?.size) {
        let hit = 0;
        for (const id of wanted) if (ids.has(id)) hit += 1;
        score = hit * 10 - Math.abs(ids.size - wanted.size);
        if (sameIds(ids, wanted)) score += 1000;
      }
      if (!best || score > best.score) best = { turret, gun, slots, score };
    }
  }
  if (!best) {
    return {
      turret: null,
      gun: null,
      slots: [...chassisSlots, ...hullSlots],
    };
  }
  const slots = wanted?.size
    ? best.slots.filter((item) => wanted.has(item.slotId))
    : best.slots;
  return { turret: best.turret, gun: best.gun, slots };
}

async function download(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Не удалось скачать модель: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function cachedFile(relative: string) {
  const safe = relative.replaceAll('\\', '/');
  if (safe.includes('..') || safe.startsWith('/'))
    throw new Error('Некорректный путь модели');
  const target = join(cacheDir(), safe);
  if (existsSync(target)) return target;
  mkdirSync(dirname(target), { recursive: true });
  const body = await download(`${MODEL_HOST}/${safe}`);
  writeFileSync(target, body);
  return target;
}

async function modelIndex() {
  const path = await cachedFile('vehicles.json');
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
}

export async function resolveModelPath(nation: string, tag: string) {
  const index = await modelIndex();
  if (index[tag]) return index[tag];
  const folder = NATION_FOLDERS[nation];
  if (!folder) throw new Error('Неизвестная нация танка');
  return `${folder}/${tag}`;
}

type ModelManifest = {
  hullPosition?: number[];
  pieces?: Record<string, { glb?: string; hardpoints?: Record<string, number[]> }>;
  modules?: Record<string, string>;
};

async function readManifest(modelPath: string) {
  const path = await cachedFile(`vehicles/${modelPath}/model.json`);
  return JSON.parse(readFileSync(path, 'utf8')) as ModelManifest;
}

function pieceFile(manifest: ModelManifest, prefix: string) {
  const names = Object.keys(manifest.pieces ?? {});
  const match = names.find((name) => name === prefix || name.startsWith(`${prefix}_`) || name.startsWith(prefix));
  if (!match) return null;
  const file = manifest.pieces?.[match]?.glb || `${match}.glb`;
  return { name: match, file };
}

export async function buildVehiclePreview(
  nation: string,
  tag: string,
  wantedSlots?: number[],
): Promise<VehiclePreview> {
  if (!isVehicleKey(nation, tag)) throw new Error('Некорректный танк');
  const root = await readVehicleXml(nation, tag);
  const wanted = wantedSlots?.length ? new Set(wantedSlots) : null;
  const picked = pickModules(root, wanted);
  const chassis = firstChassis(root);
  const hullPosition =
    parseVec3(textOf(child(chassis, 'hullPosition'))) ?? ([0, 0, 0] as Vec3);
  const turretPosition =
    parseVec3(textOf(child(child(child(root, 'hull'), 'turretPositions'), 'turret'))) ??
    ([0, 0, 0] as Vec3);
  const gunPosition =
    parseVec3(textOf(child(picked.turret, 'gunPosition'))) ?? ([0, 0, 0] as Vec3);

  const modelPath = await resolveModelPath(nation, tag);
  const manifest = await readManifest(modelPath);
  const pieces: PreviewPiece[] = [];
  const chassisPiece = pieceFile(manifest, 'Chassis');
  const hullPiece = pieceFile(manifest, 'Hull');
  const turretPiece = pieceFile(manifest, 'Turret');
  const gunPiece = pieceFile(manifest, 'Gun');
  if (chassisPiece) pieces.push({ ...chassisPiece, offset: [0, 0, 0] });
  if (hullPiece) pieces.push({ ...hullPiece, offset: mirrorX(hullPosition) });
  const turretOffset = add(mirrorX(hullPosition), mirrorX(turretPosition));
  if (turretPiece) pieces.push({ ...turretPiece, offset: turretOffset });
  if (gunPiece)
    pieces.push({
      ...gunPiece,
      offset: add(turretOffset, mirrorX(gunPosition)),
    });

  for (const piece of pieces) {
    await cachedFile(`vehicles/${modelPath}/${piece.file}`);
  }

  return {
    nation,
    tag,
    modelPath,
    pieces,
    slots: picked.slots,
  };
}

export async function readPreviewModelFile(
  nation: string,
  tag: string,
  file: string,
) {
  if (!isVehicleKey(nation, tag)) throw new Error('Некорректный танк');
  if (!/^[A-Za-z0-9._-]+\.glb$/.test(file))
    throw new Error('Некорректный файл модели');
  const modelPath = await resolveModelPath(nation, tag);
  const path = await cachedFile(`vehicles/${modelPath}/${file}`);
  return readFileSync(path);
}
