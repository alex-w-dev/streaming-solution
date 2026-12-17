import {
  BadRequestException,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { localObsConfig, Obs, type ObsConfig } from '../streaming/obs';
import { Storage } from '../streaming/storage';
import {
  downloadBackground,
  normalizeBackground,
  parseImageUrl,
} from './image-convert';
import {
  BACKGROUNDS_DIR,
  findLocalBackground,
  listCachedIconVehicles,
  listLocalBackgrounds,
  MAX_BACKGROUND_BYTES,
  readBackgroundFile,
  removeLocalBackground,
  saveLocalBackground,
  VISITED_FILE,
  type LocalBackground,
} from './vehicle-backgrounds';
import {
  DEFAULT_INTERIOR_NAME,
  ensureDefaultInterior,
  extractVehicleIcon,
} from './vehicle-icons';

export type VehicleContext = 'hangar' | 'battle';

export interface VehicleEvent {
  nation: string;
  tag: string;
  name: string;
  level?: number;
  context: VehicleContext;
}

export interface VehicleState {
  nation?: string;
  tag?: string;
  name?: string;
  level?: number;
  context?: VehicleContext;
  updatedAt?: string;
  imageUrl: string;
  usingDefault: boolean;
  obsUpdated: boolean;
  error?: string;
}

export interface VisitedVehicle {
  nation: string;
  tag: string;
  name: string;
  level?: number;
  context?: VehicleContext;
  lastSeen: string;
  hasBackground: boolean;
  fileName?: string;
  imageUrl?: string;
  current: boolean;
}

const nationPattern = /^[a-z][a-z0-9_]{0,31}$/;
const tagPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export function parseVehicleEvent(body: unknown): VehicleEvent {
  if (!body || typeof body !== 'object')
    throw new BadRequestException('Нужен JSON с текущим танком');
  const value = body as Record<string, unknown>;
  const nation = typeof value.nation === 'string' ? value.nation.trim() : '';
  const tag = typeof value.tag === 'string' ? value.tag.trim() : '';
  const name =
    typeof value.name === 'string' && value.name.trim()
      ? value.name.trim().slice(0, 80)
      : tag;
  const context = value.context;
  if (!nationPattern.test(nation) || !tagPattern.test(tag))
    throw new BadRequestException('Некорректный танк');
  if (context !== 'hangar' && context !== 'battle')
    throw new BadRequestException('Некорректный контекст танка');
  const level =
    typeof value.level === 'number' &&
    Number.isInteger(value.level) &&
    value.level >= 1 &&
    value.level <= 11
      ? value.level
      : undefined;
  return { nation, tag, name, level, context };
}

export function parseVehicleKey(nation: string, tag: string) {
  if (!nationPattern.test(nation) || !tagPattern.test(tag))
    throw new BadRequestException('Некорректный танк');
  return { nation, tag };
}

@Injectable()
export class VehicleService implements OnModuleInit, OnModuleDestroy {
  private readonly storage: Storage;
  private readonly iconsDir: string;
  private readonly backgroundsDir: string;
  private readonly fallbackPath: string;
  private readonly obs: Obs;

  constructor() {
    this.storage = new Storage();
    this.iconsDir = join(this.storage.directory, 'vehicle-icons');
    this.backgroundsDir = join(this.storage.directory, BACKGROUNDS_DIR);
    this.fallbackPath = join(
      process.env.LOCALAPPDATA ?? this.storage.directory,
      'streaming-solution',
      'current-vehicle.json',
    );
    this.obs = new Obs({
      ...localObsConfig(),
      ...this.storage.read<ObsConfig>('obs.json', {}),
      ...(process.env.OBS_WEBSOCKET_PASSWORD && {
        password: process.env.OBS_WEBSOCKET_PASSWORD,
      }),
    });
  }
  private state: VehicleState = {
    imageUrl: '/api/game/vehicle/image',
    usingDefault: true,
    obsUpdated: false,
  };
  private imagePath: string | null = null;
  private imageStamp = '';
  private fallbackMtime = 0;
  private timer: NodeJS.Timeout | null = null;
  private applying = Promise.resolve();
  private visited = new Map<string, Omit<VisitedVehicle, 'hasBackground' | 'current'>>();

  onModuleInit() {
    const fallback = ensureDefaultInterior(this.iconsDir);
    this.imagePath = fallback;
    this.state = {
      ...this.state,
      usingDefault: true,
      imageUrl: this.imageUrl(),
    };
    this.loadVisited();
    this.seedVisitedFromCache();
    if (fallback) void this.applyImage(fallback, true);
    this.readFallback();
    this.timer = setInterval(() => {
      this.readFallback();
      this.syncCurrentBackground();
    }, 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  current(): VehicleState {
    return { ...this.state, imageUrl: this.imageUrl() };
  }

  image() {
    const path = this.imagePath;
    if (!path || !existsSync(path)) return null;
    return readBackgroundFile(path) ?? {
      body: readFileSync(path),
      type: path.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
    };
  }

  list() {
    this.seedVisitedFromCache();
    const currentKey =
      this.state.nation && this.state.tag
        ? `${this.state.nation}:${this.state.tag}`
        : '';
    const vehicles = [...this.visited.values()]
      .map((item) => this.describe(item, currentKey))
      .sort((left, right) => {
        if (left.current !== right.current) return left.current ? -1 : 1;
        return right.lastSeen.localeCompare(left.lastSeen);
      });
    return {
      folder: this.backgroundsDir,
      current: this.current(),
      vehicles,
    };
  }

  backgroundImage(nation: string, tag: string) {
    parseVehicleKey(nation, tag);
    const local = findLocalBackground(this.backgroundsDir, nation, tag);
    if (!local) return null;
    return readBackgroundFile(local.path);
  }

  async accept(body: unknown) {
    const event = parseVehicleEvent(body);
    await this.applyEvent(event);
    return this.current();
  }

  async saveBackgroundFromUrl(nation: string, tag: string, body: unknown) {
    parseVehicleKey(nation, tag);
    const url =
      body && typeof body === 'object' && 'url' in body
        ? (body as { url?: unknown }).url
        : undefined;
    try {
      parseImageUrl(url);
      return await this.saveBackground(
        nation,
        tag,
        await downloadBackground(String(url)),
      );
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Не удалось загрузить фон по ссылке',
      );
    }
  }

  async saveBackground(nation: string, tag: string, body?: Buffer) {
    parseVehicleKey(nation, tag);
    if (!body?.length || body.length > MAX_BACKGROUND_BYTES)
      throw new BadRequestException(
        'Выберите изображение размером до 20 МБ: файл или ссылку',
      );
    let normalized: Buffer;
    try {
      normalized = (await normalizeBackground(body)).body;
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error
          ? error.message
          : 'Не удалось преобразовать изображение в PNG или JPEG',
      );
    }
    const saved = saveLocalBackground(
      this.backgroundsDir,
      nation,
      tag,
      normalized,
    );
    if (!saved)
      throw new BadRequestException(
        'Не удалось сохранить фон в PNG или JPEG размером до 20 МБ',
      );
    this.remember({
      nation,
      tag,
      name: this.visited.get(`${nation}:${tag}`)?.name ?? tag,
      lastSeen: new Date().toISOString(),
    });
    await this.refreshIfCurrent(nation, tag, saved);
    return this.describe(
      this.visited.get(`${nation}:${tag}`)!,
      this.state.nation && this.state.tag
        ? `${this.state.nation}:${this.state.tag}`
        : '',
    );
  }

  async clearBackground(nation: string, tag: string) {
    parseVehicleKey(nation, tag);
    removeLocalBackground(this.backgroundsDir, nation, tag);
    await this.refreshIfCurrent(nation, tag, null);
    const item = this.visited.get(`${nation}:${tag}`);
    return item
      ? this.describe(
          item,
          this.state.nation && this.state.tag
            ? `${this.state.nation}:${this.state.tag}`
            : '',
        )
      : { nation, tag, hasBackground: false };
  }

  private imageUrl() {
    const stamp = this.state.updatedAt ?? 'default';
    return `/api/game/vehicle/image?t=${encodeURIComponent(stamp)}`;
  }

  private interiorSource() {
    return (
      this.storage.read<ObsConfig>('obs.json', {}).interiorSource ??
      'фон интерьер танка'
    );
  }

  private vehicleKey(nation: string, tag: string) {
    return `${nation}:${tag}`;
  }

  private loadVisited() {
    const saved = this.storage.read<VisitedVehicle[]>(VISITED_FILE, []);
    this.visited.clear();
    for (const item of saved) {
      if (!item?.nation || !item.tag) continue;
      this.visited.set(this.vehicleKey(item.nation, item.tag), {
        nation: item.nation,
        tag: item.tag,
        name: item.name || item.tag,
        level: item.level,
        context: item.context,
        lastSeen: item.lastSeen || '',
      });
    }
  }

  private persistVisited() {
    this.storage.write(
      VISITED_FILE,
      [...this.visited.values()].map((item) => ({
        nation: item.nation,
        tag: item.tag,
        name: item.name,
        ...(item.level && { level: item.level }),
        ...(item.context && { context: item.context }),
        lastSeen: item.lastSeen,
      })),
    );
  }

  private seedVisitedFromCache() {
    let changed = false;
    for (const item of [
      ...listCachedIconVehicles(this.iconsDir),
      ...listLocalBackgrounds(this.backgroundsDir),
    ]) {
      const key = this.vehicleKey(item.nation, item.tag);
      if (this.visited.has(key)) continue;
      this.visited.set(key, {
        nation: item.nation,
        tag: item.tag,
        name: item.tag,
        lastSeen: '',
      });
      changed = true;
    }
    if (changed) this.persistVisited();
  }

  private remember(event: {
    nation: string;
    tag: string;
    name: string;
    level?: number;
    context?: VehicleContext;
    lastSeen: string;
  }) {
    const key = this.vehicleKey(event.nation, event.tag);
    const previous = this.visited.get(key);
    this.visited.set(key, {
      nation: event.nation,
      tag: event.tag,
      name: event.name || previous?.name || event.tag,
      level: event.level ?? previous?.level,
      context: event.context ?? previous?.context,
      lastSeen: event.lastSeen,
    });
    this.persistVisited();
  }

  private describe(
    item: Omit<VisitedVehicle, 'hasBackground' | 'current'>,
    currentKey: string,
  ): VisitedVehicle {
    const local = findLocalBackground(
      this.backgroundsDir,
      item.nation,
      item.tag,
    );
    return {
      ...item,
      hasBackground: Boolean(local),
      fileName: local?.fileName,
      imageUrl: local
        ? `/api/game/vehicles/${encodeURIComponent(item.nation)}/${encodeURIComponent(item.tag)}/background?t=${local.mtimeMs}`
        : undefined,
      current: currentKey === this.vehicleKey(item.nation, item.tag),
    };
  }

  private readFallback() {
    try {
      if (!existsSync(this.fallbackPath)) return;
      const mtime = statSync(this.fallbackPath).mtimeMs;
      if (mtime <= this.fallbackMtime) return;
      this.fallbackMtime = mtime;
      const payload = JSON.parse(readFileSync(this.fallbackPath, 'utf8')) as unknown;
      void this.accept(payload).catch(() => undefined);
    } catch {
      // Повреждённый запасной файл пропускаем до следующей записи мода.
    }
  }

  private syncCurrentBackground() {
    if (!this.state.nation || !this.state.tag) return;
    const custom = findLocalBackground(
      this.backgroundsDir,
      this.state.nation,
      this.state.tag,
    );
    const fallback = ensureDefaultInterior(this.iconsDir);
    const imagePath = custom?.path ?? fallback;
    if (!imagePath) return;
    const stamp = `${resolve(imagePath)}:${custom?.mtimeMs ?? 0}`;
    if (stamp === this.imageStamp) return;
    void this.applyImage(imagePath, !custom);
  }

  private async applyEvent(event: VehicleEvent) {
    this.remember({ ...event, lastSeen: new Date().toISOString() });
    void extractVehicleIcon(event.nation, event.tag, this.iconsDir).catch(
      () => undefined,
    );
    const custom = findLocalBackground(
      this.backgroundsDir,
      event.nation,
      event.tag,
    );
    const fallback = ensureDefaultInterior(this.iconsDir);
    const usingDefault = !custom;
    const imagePath = custom?.path ?? fallback;
    this.state = {
      nation: event.nation,
      tag: event.tag,
      name: event.name,
      level: event.level,
      context: event.context,
      updatedAt: new Date().toISOString(),
      imageUrl: '/api/game/vehicle/image',
      usingDefault,
      obsUpdated: false,
      error: imagePath
        ? undefined
        : 'Нет фона танка и нет сохранённого фона по умолчанию',
    };
    this.state.imageUrl = this.imageUrl();
    if (!imagePath) return;
    await this.applyImage(imagePath, usingDefault, custom?.mtimeMs ?? 0);
  }

  private async refreshIfCurrent(
    nation: string,
    tag: string,
    custom: LocalBackground | null,
  ) {
    if (this.state.nation !== nation || this.state.tag !== tag) return;
    const fallback = ensureDefaultInterior(this.iconsDir);
    const imagePath = custom?.path ?? fallback;
    this.state = {
      ...this.state,
      updatedAt: new Date().toISOString(),
      usingDefault: !custom,
      obsUpdated: false,
    };
    this.state.imageUrl = this.imageUrl();
    if (!imagePath) return;
    await this.applyImage(imagePath, !custom, custom?.mtimeMs ?? 0);
  }

  private applyImage(
    imagePath: string,
    usingDefault: boolean,
    mtimeMs = 0,
  ) {
    this.applying = this.applying.then(async () => {
      this.imagePath = resolve(imagePath);
      this.imageStamp = `${this.imagePath}:${mtimeMs}`;
      this.state = { ...this.state, usingDefault };
      try {
        const defaultFile = ensureDefaultInterior(this.iconsDir);
        await this.obs.setImageFile(
          this.interiorSource(),
          this.imagePath,
          defaultFile
            ? {
                defaultFile,
                layoutFile: join(
                  this.storage.directory,
                  'obs-interior-layout.json',
                ),
              }
            : undefined,
        );
        this.state = { ...this.state, obsUpdated: true, error: undefined };
      } catch {
        this.state = {
          ...this.state,
          obsUpdated: false,
          error: 'OBS WebSocket недоступен: проверьте OBS, порт и пароль',
        };
      }
    });
    return this.applying;
  }
}

export function defaultInteriorFile(directory: string) {
  return join(directory, DEFAULT_INTERIOR_NAME);
}
