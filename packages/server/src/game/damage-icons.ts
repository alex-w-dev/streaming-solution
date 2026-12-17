import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gameDirectory } from './vehicle-icons';
import { readZipEntry } from './zip-entry';

const PACKAGE_NAMES = ['gui-part1.pkg', 'gui-part2.pkg'];
const ATLAS_XML = 'gui/flash/atlases/battleAtlas.xml';
const ATLAS_DDS = 'gui/flash/atlases/battleAtlas.dds';
const ICON_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const BASES = new Set([
  'engine',
  'ammoBay',
  'fuelTank',
  'gun',
  'turretRotator',
  'surveyingDevice',
  'radio',
  'chassis',
  'wheel',
  'commander',
  'driver',
  'gunner',
  'loader',
  'radioman',
]);
const STAT_ICONS = new Set([
  'damageDealt',
  'damageBlockedByArmor',
  'damageLog_assist_16x16',
  'ribbonsDamage',
  'ribbonsArmor',
]);

export type AtlasSprite = {
  x: number;
  y: number;
  width: number;
  height: number;
};

function ffmpeg() {
  return process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
}

function run(command: string, args: string[]) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

export function parseAtlas(xml: string) {
  const sprites = new Map<string, AtlasSprite>();
  const pattern =
    /<SubTexture>\s*<name>\s*([^<]+?)\s*<\/name>\s*<x>\s*(\d+)\s*<\/x>\s*<y>\s*(\d+)\s*<\/y>\s*<width>\s*(\d+)\s*<\/width>\s*<height>\s*(\d+)\s*<\/height>/g;
  for (const match of xml.matchAll(pattern)) {
    sprites.set(match[1].trim(), {
      x: Number(match[2]),
      y: Number(match[3]),
      width: Number(match[4]),
      height: Number(match[5]),
    });
  }
  return sprites;
}

export function iconFallbacks(name: string) {
  if (!ICON_NAME.test(name)) return [];
  if (STAT_ICONS.has(name)) return [name];
  const base = name.replace(/_(orange|red|critical|destroyed)$/, '');
  if (!BASES.has(base)) return [];
  const names = [name];
  if (name.endsWith('_red') || name.endsWith('_destroyed'))
    names.push(`${base}_orange`, `${base}_critical`, base);
  else if (name.endsWith('_orange') || name.endsWith('_critical'))
    names.push(base);
  return [...new Set(names)];
}

async function readPackageFile(gameDir: string, entry: string) {
  for (const pkg of PACKAGE_NAMES) {
    const path = join(gameDir, 'res', 'packages', pkg);
    if (!existsSync(path)) continue;
    const data = await readZipEntry(path, entry);
    if (data?.length) return data;
  }
  return null;
}

async function ensureAtlas(directory: string, gameDir: string) {
  mkdirSync(directory, { recursive: true });
  const xmlPath = join(directory, 'battleAtlas.xml');
  const ddsPath = join(directory, 'battleAtlas.dds');
  if (!existsSync(xmlPath) || !existsSync(ddsPath)) {
    const [xml, dds] = await Promise.all([
      readPackageFile(gameDir, ATLAS_XML),
      readPackageFile(gameDir, ATLAS_DDS),
    ]);
    if (!xml?.length || !dds?.length) return null;
    writeFileSync(xmlPath, xml);
    writeFileSync(ddsPath, dds);
  }
  return { xmlPath, ddsPath };
}

async function extractDamageIconNow(
  name: string,
  directory: string,
  gameDir: string,
) {
  const candidates = iconFallbacks(name);
  if (!candidates.length) return null;
  for (const candidate of candidates) {
    const cached = join(directory, `${candidate}.png`);
    if (existsSync(cached)) return cached;
  }
  const atlas = await ensureAtlas(directory, gameDir);
  if (!atlas) return null;
  const sprites = parseAtlas(readFileSync(atlas.xmlPath, 'utf8'));
  for (const candidate of candidates) {
    const sprite = sprites.get(candidate);
    if (!sprite) continue;
    const cached = join(directory, `${candidate}.png`);
    if (existsSync(cached)) return cached;
    const temp = join(directory, `${candidate}.tmp.png`);
    try {
      const code = await run(ffmpeg(), [
        '-y',
        '-i',
        atlas.ddsPath,
        '-frames:v',
        '1',
        '-update',
        '1',
        '-vf',
        `crop=${sprite.width}:${sprite.height}:${sprite.x}:${sprite.y}`,
        temp,
      ]);
      if (code !== 0 || !existsSync(temp)) continue;
      renameSync(temp, cached);
      return cached;
    } catch {
      continue;
    }
  }
  return null;
}

let extractQueue = Promise.resolve();

export async function extractDamageIcon(
  name: string,
  directory: string,
  gameDir = gameDirectory(),
) {
  const task = extractQueue.then(() => extractDamageIconNow(name, directory, gameDir));
  extractQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}
