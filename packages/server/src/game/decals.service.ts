import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { downloadBackground, normalizeBackground } from './image-convert';
import {
  type DecalPlacement,
  type DecalsConfig,
  type HangarSnapshot,
  defaultGameDir,
  decalsImagesDir,
  ensureDecalsDirs,
  hangarFallbackPath,
  isDecalId,
  isVehicleKey,
  MAX_DECAL_BYTES,
  nextCarrier,
  nextDecalId,
  parseHangarSnapshot,
  readClientVersion,
  readDecalsConfig,
  resModsDir,
  vehicleKey,
  writeDecalsConfig,
} from './decals';
import {
  buildVehiclePreview,
  readPreviewModelFile,
} from './vehicle-preview';

function ddsTool() {
  let current = __dirname;
  for (let i = 0; i < 8; i += 1) {
    const candidate = join(current, 'wot-mods', 'tools', 'dds.py');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return join(process.cwd(), 'wot-mods', 'tools', 'dds.py');
}

function runPython(args: string[]) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn('python', args, { windowsHide: true });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer | string) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk: Buffer | string) => {
        stderr += chunk.toString();
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          reject(
            new Error(
              'Не найден python: нужен Python 3 с Pillow для конвертации декалей в DDS',
            ),
          );
          return;
        }
        reject(error);
      });
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    },
  );
}

@Injectable()
export class DecalsService {
  private hangar: HangarSnapshot | null = null;
  private hangarMtime = 0;

  private gameDir() {
    return defaultGameDir();
  }

  private readHangar(): HangarSnapshot | null {
    const fallback = hangarFallbackPath();
    try {
      if (existsSync(fallback)) {
        const mtime = statSync(fallback).mtimeMs;
        if (!this.hangar || mtime > this.hangarMtime) {
          this.hangar = parseHangarSnapshot(
            JSON.parse(readFileSync(fallback, 'utf8')) as unknown,
          );
          this.hangarMtime = mtime;
        }
      }
    } catch {
      // снимок необязателен
    }
    return this.hangar;
  }

  acceptHangar(body: unknown) {
    try {
      this.hangar = parseHangarSnapshot(body);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Некорректный снимок ангара',
      );
    }
    const folder = dirname(hangarFallbackPath());
    mkdirSync(folder, { recursive: true });
    writeFileSync(hangarFallbackPath(), JSON.stringify(this.hangar), 'utf8');
    this.hangarMtime = Date.now();
    return this.hangar;
  }

  status() {
    const gameDir = this.gameDir();
    const gameExists = existsSync(gameDir);
    let version: string | null = null;
    let versionError: string | undefined;
    try {
      version = gameExists ? readClientVersion(gameDir) : null;
    } catch (error) {
      versionError =
        error instanceof Error ? error.message : 'Не удалось прочитать версию';
    }
    const config = readDecalsConfig(gameDir);
    const imagesDir = decalsImagesDir(gameDir);
    const hangar = this.readHangar();
    const hangarAge = hangar?.updatedAt
      ? Date.now() - Date.parse(hangar.updatedAt)
      : Number.POSITIVE_INFINITY;
    const decals = config.decals.map((decal) => {
      const ddsPath = join(imagesDir, decal.image);
      const previewPath = join(imagesDir, decal.image.replace(/\.dds$/i, '.png'));
      const appliedPath = version
        ? join(resModsDir(gameDir, version), ...decal.carrierTexture.split('/'))
        : null;
      return {
        id: decal.id,
        name: decal.name,
        image: decal.image,
        carrierTexture: decal.carrierTexture,
        hasImage: existsSync(ddsPath),
        previewUrl: existsSync(previewPath)
          ? `/api/game/decals/${decal.id}/preview?ts=${Date.now()}`
          : null,
        applied: Boolean(appliedPath && existsSync(appliedPath)),
      };
    });
    return {
      enabled: config.enabled,
      gameDir,
      gameExists,
      version,
      versionError,
      imagesDir,
      canCreate: Boolean(nextCarrier(config.decals.map((item) => item.carrierTexture))),
      decals,
      vehicles: config.vehicles,
      hangar: hangar
        ? {
            ...hangar,
            live: hangarAge < 20_000,
          }
        : { current: null, vehicles: [], updatedAt: null, live: false },
      note: 'Декаль — отдельная картинка. Создайте декаль и загрузите картинку. В ангаре кнопка «Декали» открывает окно с этой страницей: выберите место на танке и декаль из списка. То же можно сделать здесь. Замена картинки обновляет её на всех танках, где она стоит. Покупка в Exterior не нужна, видно только вам.',
    };
  }

  async layout(nation: string, tag: string) {
    if (!isVehicleKey(nation, tag))
      throw new BadRequestException('Некорректный танк');
    const hangar = this.readHangar();
    const vehicle = hangar?.vehicles.find(
      (item) => item.nation === nation && item.tag === tag,
    );
    try {
      return await buildVehiclePreview(
        nation,
        tag,
        vehicle?.slots.map((slot) => slot.slotId),
      );
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Не удалось собрать модель танка',
      );
    }
  }

  async modelFile(nation: string, tag: string, file: string) {
    try {
      return await readPreviewModelFile(nation, tag, file);
    } catch (error) {
      throw new NotFoundException(
        error instanceof Error ? error.message : 'Модель танка не найдена',
      );
    }
  }

  preview(decalId: string) {
    const decal = this.requireDecal(decalId);
    const previewPath = join(
      decalsImagesDir(this.gameDir()),
      decal.image.replace(/\.dds$/i, '.png'),
    );
    if (!existsSync(previewPath))
      throw new NotFoundException('Превью для декали ещё нет');
    return {
      body: readFileSync(previewPath),
      type: 'image/png' as const,
    };
  }

  create(payload: unknown) {
    const gameDir = this.gameDir();
    if (!existsSync(gameDir))
      throw new BadRequestException(`Клиент не найден: ${gameDir}`);
    const name =
      payload && typeof payload === 'object' && 'name' in payload
        ? String((payload as { name?: unknown }).name ?? '').trim()
        : '';
    if (!name) throw new BadRequestException('Укажите имя декали');
    const config = readDecalsConfig(gameDir);
    const carrier = nextCarrier(config.decals.map((item) => item.carrierTexture));
    if (!carrier)
      throw new BadRequestException('Свободных носителей для новой декали нет');
    const id = nextDecalId(
      config.decals.map((item) => item.id),
      name,
    );
    config.decals.push({
      id,
      name: name.slice(0, 80),
      image: `${id}.dds`,
      carrierTexture: carrier,
    });
    writeDecalsConfig(config, gameDir);
    return this.status();
  }

  rename(decalId: string, payload: unknown) {
    const decal = this.requireDecal(decalId);
    const name =
      payload && typeof payload === 'object' && 'name' in payload
        ? String((payload as { name?: unknown }).name ?? '').trim()
        : '';
    if (!name) throw new BadRequestException('Укажите имя декали');
    const gameDir = this.gameDir();
    const config = readDecalsConfig(gameDir);
    const current = config.decals.find((item) => item.id === decal.id);
    if (!current) throw new NotFoundException('Декаль не найдена');
    current.name = name.slice(0, 80);
    writeDecalsConfig(config, gameDir);
    return this.status();
  }

  async saveUpload(decalId: string, body?: Buffer) {
    if (!body?.length) throw new BadRequestException('Выберите файл изображения');
    if (body.length > MAX_DECAL_BYTES)
      throw new BadRequestException('Изображение больше 20 МБ');
    const normalized = await normalizeBackground(body);
    return this.applyDecalImage(this.requireDecal(decalId).id, normalized.body);
  }

  async saveUrl(decalId: string, payload: unknown) {
    const url =
      payload && typeof payload === 'object' && 'url' in payload
        ? String((payload as { url?: unknown }).url ?? '')
        : '';
    const downloaded = await downloadBackground(url);
    const normalized = await normalizeBackground(downloaded);
    return this.applyDecalImage(this.requireDecal(decalId).id, normalized.body);
  }

  remove(decalId: string) {
    const decal = this.requireDecal(decalId);
    const gameDir = this.gameDir();
    const config = readDecalsConfig(gameDir);
    const imagesDir = decalsImagesDir(gameDir);
    for (const path of [
      join(imagesDir, decal.image),
      join(imagesDir, decal.image.replace(/\.dds$/i, '.png')),
    ]) {
      if (existsSync(path)) unlinkSync(path);
    }
    try {
      const version = readClientVersion(gameDir);
      const applied = join(
        resModsDir(gameDir, version),
        ...decal.carrierTexture.split('/'),
      );
      if (existsSync(applied)) unlinkSync(applied);
    } catch {
      // версия клиента может быть недоступна
    }
    config.decals = config.decals.filter((item) => item.id !== decal.id);
    for (const [key, placements] of Object.entries(config.vehicles)) {
      const next = placements.filter((item) => item.decalId !== decal.id);
      if (next.length) config.vehicles[key] = next;
      else delete config.vehicles[key];
    }
    writeDecalsConfig(config, gameDir);
    return this.status();
  }

  saveVehicle(nation: string, tag: string, payload: unknown) {
    if (!isVehicleKey(nation, tag))
      throw new BadRequestException('Некорректный танк');
    const gameDir = this.gameDir();
    const config = readDecalsConfig(gameDir);
    const placements = this.parsePlacements(payload, config);
    const key = vehicleKey(nation, tag);
    if (placements.length) config.vehicles[key] = placements;
    else delete config.vehicles[key];
    writeDecalsConfig(config, gameDir);
    return this.status();
  }

  private parsePlacements(payload: unknown, config: DecalsConfig): DecalPlacement[] {
    const list = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && 'placements' in payload
        ? (payload as { placements?: unknown }).placements
        : null;
    if (!Array.isArray(list))
      throw new BadRequestException('Нужен список установок танка');
    const decalIds = new Set(config.decals.map((item) => item.id));
    const usedSlots = new Set<number>();
    const placements: DecalPlacement[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const decalId = String((item as { decalId?: unknown }).decalId ?? '').trim();
      const slotId = Number((item as { slotId?: unknown }).slotId);
      if (!decalIds.has(decalId))
        throw new BadRequestException(`Декаль не найдена: ${decalId}`);
      if (!Number.isInteger(slotId) || slotId <= 0)
        throw new BadRequestException('Некорректный слот');
      if (usedSlots.has(slotId))
        throw new BadRequestException('Один слот нельзя занять двумя декалями');
      usedSlots.add(slotId);
      placements.push({ decalId, slotId });
    }
    return placements;
  }

  private requireDecal(decalId: string) {
    if (!isDecalId(decalId))
      throw new BadRequestException('Некорректный идентификатор декали');
    const config = readDecalsConfig(this.gameDir());
    const decal = config.decals.find((item) => item.id === decalId);
    if (!decal) throw new NotFoundException('Декаль не найдена');
    return decal;
  }

  private async applyDecalImage(decalId: string, imageBody: Buffer) {
    const gameDir = this.gameDir();
    if (!existsSync(gameDir))
      throw new BadRequestException(`Клиент не найден: ${gameDir}`);
    ensureDecalsDirs(gameDir);
    const config = readDecalsConfig(gameDir);
    const decal = config.decals.find((item) => item.id === decalId);
    if (!decal) throw new NotFoundException('Декаль не найдена');
    const imagesDir = decalsImagesDir(gameDir);
    const ddsPath = join(imagesDir, decal.image);
    const tool = ddsTool();
    if (!existsSync(tool))
      throw new BadRequestException(`Не найден конвертер DDS: ${tool}`);

    const directory = await mkdtemp(join(tmpdir(), 'decal-'));
    const source = join(directory, 'source.bin');
    try {
      await writeFile(source, imageBody);
      const result = await runPython([
        tool,
        source,
        ddsPath,
        '--size',
        String(config.size || 512),
      ]);
      if (result.code !== 0)
        throw new BadRequestException(
          result.stderr.trim() ||
            'Не удалось конвертировать изображение в DDS (нужен Python 3 + Pillow)',
        );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    const version = readClientVersion(gameDir);
    const applied = join(
      resModsDir(gameDir, version),
      ...decal.carrierTexture.split('/'),
    );
    mkdirSync(dirname(applied), { recursive: true });
    copyFileSync(ddsPath, applied);
    writeDecalsConfig(config, gameDir);
    return this.status();
  }
}
