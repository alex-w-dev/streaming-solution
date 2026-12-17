import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readZipEntry } from './zip-entry';

export const DEFAULT_INTERIOR_NAME = 'default-interior.jpeg';

const PACKAGE_NAMES = ['gui-part1.pkg', 'gui-part2.pkg'];

export function gameDirectory() {
  return process.env.WOT_GAME_DIR ?? 'C:\\Games\\Tanki';
}

export function iconCandidates(nation: string, tag: string) {
  const lower = tag.toLowerCase();
  const underscored = lower.replaceAll('-', '_');
  return [
    `gui/maps/icons/vehicle/x380x304/${lower}.png`,
    `gui/maps/icons/vehicle/420x307/${underscored}.png`,
    `gui/maps/icons/vehicle/420x307/${lower}.png`,
    `gui/maps/icons/vehicle/${nation}-${tag}.png`,
  ];
}

function sceneInteriorPath() {
  if (!process.env.APPDATA) return null;
  try {
    const scene = JSON.parse(
      readFileSync(
        join(process.env.APPDATA, 'obs-studio', 'basic', 'scenes', 'Gaming.json'),
        'utf8',
      ),
    ) as {
      sources?: Array<{ name?: string; settings?: { file?: string } }>;
    };
    const source = scene.sources?.find((item) => item.name === 'фон интерьер танка');
    return source?.settings?.file ?? null;
  } catch {
    return null;
  }
}

export function defaultInteriorSources() {
  return [
    process.env.DEFAULT_INTERIOR_IMAGE,
    join(homedir(), 'Downloads', 'Gemini_Generated_Image (3).jpeg'),
    sceneInteriorPath(),
  ].filter((value): value is string => Boolean(value));
}

export function ensureDefaultInterior(directory: string) {
  mkdirSync(directory, { recursive: true });
  const target = join(directory, DEFAULT_INTERIOR_NAME);
  if (existsSync(target)) return target;
  const source = defaultInteriorSources().find((path) => existsSync(path));
  if (!source) return null;
  copyFileSync(source, target);
  return target;
}

export async function extractVehicleIcon(
  nation: string,
  tag: string,
  directory: string,
  gameDir = gameDirectory(),
) {
  mkdirSync(directory, { recursive: true });
  const cacheName = `${nation}-${tag}`.replaceAll(/[^A-Za-z0-9._-]/g, '_') + '.png';
  const cached = join(directory, cacheName);
  if (existsSync(cached)) return cached;
  const packages = PACKAGE_NAMES.map((name) =>
    join(gameDir, 'res', 'packages', name),
  ).filter((path) => existsSync(path));
  for (const entry of iconCandidates(nation, tag)) {
    for (const pkg of packages) {
      const data = await readZipEntry(pkg, entry);
      if (!data?.length) continue;
      writeFileSync(cached, data);
      return cached;
    }
  }
  return null;
}
