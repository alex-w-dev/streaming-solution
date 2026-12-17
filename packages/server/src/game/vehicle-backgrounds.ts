import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const BACKGROUNDS_DIR = 'vehicle-backgrounds';
export const VISITED_FILE = 'visited-vehicles.json';
export const MAX_BACKGROUND_BYTES = 20 * 1024 * 1024;

const IMAGE_EXTS = ['.png', '.jpg', '.jpeg'] as const;

export type BackgroundExt = (typeof IMAGE_EXTS)[number];

export interface LocalBackground {
  nation: string;
  tag: string;
  path: string;
  fileName: string;
  mtimeMs: number;
}

export function backgroundStem(nation: string, tag: string) {
  return `${nation}-${tag}`.replaceAll(/[^A-Za-z0-9._-]/g, '_');
}

export function imageKind(body: Buffer): 'png' | 'jpg' | null {
  if (body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'png';
  if (body.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  return null;
}

export function parseVehicleKey(stem: string) {
  const split = stem.indexOf('-');
  if (split <= 0 || split === stem.length - 1) return null;
  const nation = stem.slice(0, split);
  const tag = stem.slice(split + 1);
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(nation)) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(tag)) return null;
  return { nation, tag };
}

function stemsFor(nation: string, tag: string) {
  return [...new Set([backgroundStem(nation, tag), tag].filter(Boolean))];
}

function listImageFiles(directory: string) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((name) =>
    IMAGE_EXTS.some((ext) => name.toLowerCase().endsWith(ext)),
  );
}

export function ensureBackgroundsDir(directory: string) {
  mkdirSync(directory, { recursive: true });
  return directory;
}

export function findLocalBackground(
  directory: string,
  nation: string,
  tag: string,
): LocalBackground | null {
  ensureBackgroundsDir(directory);
  const wanted = new Set(stemsFor(nation, tag).map((stem) => stem.toLowerCase()));
  const files = listImageFiles(directory);
  for (const fileName of files) {
    const ext = IMAGE_EXTS.find((item) => fileName.toLowerCase().endsWith(item));
    if (!ext) continue;
    const stem = fileName.slice(0, fileName.length - ext.length);
    if (!wanted.has(stem.toLowerCase())) continue;
    const path = join(directory, fileName);
    return {
      nation,
      tag,
      path,
      fileName,
      mtimeMs: statSync(path).mtimeMs,
    };
  }
  return null;
}

export function listLocalBackgrounds(directory: string): LocalBackground[] {
  ensureBackgroundsDir(directory);
  const found = new Map<string, LocalBackground>();
  for (const fileName of listImageFiles(directory)) {
    const ext = IMAGE_EXTS.find((item) => fileName.toLowerCase().endsWith(item));
    if (!ext) continue;
    const parsed = parseVehicleKey(fileName.slice(0, fileName.length - ext.length));
    if (!parsed) continue;
    const key = `${parsed.nation}:${parsed.tag}`;
    if (found.has(key)) continue;
    const path = join(directory, fileName);
    found.set(key, {
      ...parsed,
      path,
      fileName,
      mtimeMs: statSync(path).mtimeMs,
    });
  }
  return [...found.values()];
}

export function saveLocalBackground(
  directory: string,
  nation: string,
  tag: string,
  body: Buffer,
) {
  const kind = imageKind(body);
  if (!kind || body.length > MAX_BACKGROUND_BYTES) return null;
  ensureBackgroundsDir(directory);
  removeLocalBackground(directory, nation, tag);
  const fileName = `${backgroundStem(nation, tag)}.${kind === 'png' ? 'png' : 'jpg'}`;
  const path = join(directory, fileName);
  writeFileSync(path, body);
  return {
    nation,
    tag,
    path,
    fileName,
    mtimeMs: statSync(path).mtimeMs,
  } satisfies LocalBackground;
}

export function removeLocalBackground(
  directory: string,
  nation: string,
  tag: string,
) {
  const current = findLocalBackground(directory, nation, tag);
  if (!current) return false;
  unlinkSync(current.path);
  return true;
}

export function readBackgroundFile(path: string) {
  if (!existsSync(path)) return null;
  const body = readFileSync(path);
  const kind = imageKind(body);
  if (!kind) return null;
  return {
    body,
    type: kind === 'png' ? 'image/png' : 'image/jpeg',
  };
}

export function listCachedIconVehicles(iconsDir: string) {
  if (!existsSync(iconsDir)) return [];
  return readdirSync(iconsDir)
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .map((name) => parseVehicleKey(name.slice(0, -4)))
    .filter((item): item is { nation: string; tag: string } => Boolean(item));
}
