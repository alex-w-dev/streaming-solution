import {
  BadRequestException,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Storage } from '../streaming/storage';
import { extractDamageIcon } from './damage-icons';

export type DamagePartState = 'normal' | 'critical' | 'destroyed' | 'repaired';

export interface DamagePart {
  id: string;
  state: DamagePartState;
  repair?: number;
  repairSeconds?: number;
}

export interface DamageSnapshot {
  active: boolean;
  nation?: string;
  tag?: string;
  name?: string;
  shortName?: string;
  playerName?: string;
  clanTag?: string;
  health: number;
  maxHealth: number;
  damageDealt: number;
  damageBlocked: number;
  damageAssist: number;
  alive: boolean;
  destroyed: boolean;
  crewDead: boolean;
  fire: boolean;
  stun: boolean;
  modules: DamagePart[];
  crew: DamagePart[];
  preview: boolean;
  previewVariant: string;
  updatedAt: string;
}

const previewVariants = new Set([
  'full',
  'track',
  'wheels',
  'no-turret',
  'long-name',
]);

const nationPattern = /^[a-z][a-z0-9_]{0,31}$/;
const tagPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const partPattern = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const states = new Set<DamagePartState>([
  'normal',
  'critical',
  'destroyed',
  'repaired',
]);

const idleSnapshot = (): DamageSnapshot => ({
  active: false,
  health: 0,
  maxHealth: 0,
  alive: false,
  destroyed: false,
  crewDead: false,
  fire: false,
  stun: false,
  damageDealt: 0,
  damageBlocked: 0,
  damageAssist: 0,
  modules: [],
  crew: [],
  preview: false,
  previewVariant: 'full',
  updatedAt: new Date().toISOString(),
});

function asInt(value: unknown, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const number = Math.round(value);
  if (number < 0 || number > max) return null;
  return number;
}

function asFlag(value: unknown) {
  return value === true;
}

function asCount(value: unknown) {
  if (value === undefined || value === null) return 0;
  return asInt(value, 1000000);
}

function asLabel(value: unknown, max: number) {
  if (typeof value !== 'string') return '';
  const text = value.trim().replace(/\s+/g, ' ');
  if (!text || text.length > max || /[\u0000-\u001f]/.test(text)) return '';
  return text;
}

function parsePart(value: unknown, withRepair: boolean): DamagePart {
  if (!value || typeof value !== 'object')
    throw new BadRequestException('Некорректное состояние машины');
  const item = value as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const state = item.state;
  if (!partPattern.test(id) || typeof state !== 'string' || !states.has(state as DamagePartState))
    throw new BadRequestException('Некорректное состояние машины');
  const part: DamagePart = { id, state: state as DamagePartState };
  if (!withRepair) return part;
  if (item.repair !== undefined) {
    if (typeof item.repair !== 'number' || !Number.isFinite(item.repair))
      throw new BadRequestException('Некорректное состояние машины');
    part.repair = Math.max(0, Math.min(1, item.repair));
  }
  if (item.repairSeconds !== undefined) {
    const seconds = asInt(item.repairSeconds, 600);
    if (seconds === null) throw new BadRequestException('Некорректное состояние машины');
    part.repairSeconds = seconds;
  }
  return part;
}

export function parseDamageEvent(
  body: unknown,
): Omit<DamageSnapshot, 'updatedAt' | 'preview' | 'previewVariant'> {
  if (!body || typeof body !== 'object')
    throw new BadRequestException('Нужен JSON с состоянием машины');
  const value = body as Record<string, unknown>;
  if (value.active === false) {
    const idle = idleSnapshot();
    return {
      active: idle.active,
      health: idle.health,
      maxHealth: idle.maxHealth,
      alive: idle.alive,
      destroyed: idle.destroyed,
      crewDead: idle.crewDead,
      fire: idle.fire,
      stun: idle.stun,
      damageDealt: idle.damageDealt,
      damageBlocked: idle.damageBlocked,
      damageAssist: idle.damageAssist,
      modules: idle.modules,
      crew: idle.crew,
    };
  }
  if (value.active !== true)
    throw new BadRequestException('Некорректное состояние машины');
  const nation = typeof value.nation === 'string' ? value.nation.trim() : '';
  const tag = typeof value.tag === 'string' ? value.tag.trim() : '';
  const name =
    typeof value.name === 'string' && value.name.trim()
      ? value.name.trim().slice(0, 80)
      : tag;
  const shortName = asLabel(value.shortName, 40) || name;
  const playerName = asLabel(value.playerName, 48);
  const clanTag = asLabel(value.clanTag, 16).replace(/^\[/, '').replace(/\]$/, '');
  const damageDealt = asCount(value.damageDealt);
  const damageBlocked = asCount(value.damageBlocked);
  const damageAssist = asCount(value.damageAssist);
  if (damageDealt === null || damageBlocked === null || damageAssist === null)
    throw new BadRequestException('Некорректный урон');
  if (!nationPattern.test(nation) || !tagPattern.test(tag))
    throw new BadRequestException('Некорректный танк');
  const health = asInt(value.health, 100000);
  const maxHealth = asInt(value.maxHealth, 100000);
  if (health === null || maxHealth === null || maxHealth < 1)
    throw new BadRequestException('Некорректная прочность');
  if (!Array.isArray(value.modules) || !Array.isArray(value.crew))
    throw new BadRequestException('Некорректное состояние машины');
  if (value.modules.length > 24 || value.crew.length > 12)
    throw new BadRequestException('Некорректное состояние машины');
  return {
    active: true,
    nation,
    tag,
    name,
    shortName,
    playerName,
    clanTag,
    health: Math.min(health, maxHealth),
    damageDealt,
    damageBlocked,
    damageAssist,
    maxHealth,
    alive: value.alive !== false && health > 0 && value.crewDead !== true,
    destroyed: value.destroyed === true || health <= 0,
    crewDead: asFlag(value.crewDead),
    fire: asFlag(value.fire),
    stun: asFlag(value.stun),
    modules: value.modules.map((item) => parsePart(item, true)),
    crew: value.crew.map((item) => parsePart(item, false)),
  };
}

@Injectable()
export class DamageService implements OnModuleInit, OnModuleDestroy {
  private readonly storage = new Storage();
  private readonly fallbackPath = join(
    process.env.LOCALAPPDATA ?? this.storage.directory,
    'streaming-solution',
    'current-damage.json',
  );
  private readonly iconsDir = join(this.storage.directory, 'damage-icons');
  private state: DamageSnapshot = idleSnapshot();
  private preview = false;
  private previewVariant = 'full';
  private fallbackMtime = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly listeners = new Set<(state: DamageSnapshot) => void>();

  onModuleInit() {
    const saved = this.readPreview();
    this.preview = saved.preview;
    this.previewVariant = saved.variant;
    this.readFallback();
    this.timer = setInterval(() => this.readFallback(), 250);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  current(): DamageSnapshot {
    return {
      ...this.state,
      preview: this.preview,
      previewVariant: this.previewVariant,
      modules: this.state.modules.map((item) => ({ ...item })),
      crew: this.state.crew.map((item) => ({ ...item })),
    };
  }

  setPreview(body: unknown) {
    if (!body || typeof body !== 'object')
      throw new BadRequestException('Нужен флаг тестовой панели');
    const value = body as { preview?: unknown; variant?: unknown };
    if (value.preview === undefined && value.variant === undefined)
      throw new BadRequestException('Нужен флаг тестовой панели');
    if (value.preview !== undefined) {
      if (typeof value.preview !== 'boolean')
        throw new BadRequestException('Нужен флаг тестовой панели');
      this.preview = value.preview;
    }
    if (value.variant !== undefined) {
      if (typeof value.variant !== 'string' || !previewVariants.has(value.variant))
        throw new BadRequestException('Неизвестный вариант примера');
      this.previewVariant = value.variant;
    }
    this.storage.write('damage-preview.json', {
      preview: this.preview,
      variant: this.previewVariant,
    });
    const snapshot = this.current();
    for (const listener of this.listeners) listener(snapshot);
    return snapshot;
  }

  onChange(listener: (state: DamageSnapshot) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async icon(name: string) {
    const path = await extractDamageIcon(name, this.iconsDir);
    if (!path) return null;
    return { body: readFileSync(path), type: 'image/png' as const };
  }

  accept(body: unknown) {
    const event = parseDamageEvent(body);
    this.state = {
      ...event,
      preview: this.preview,
      previewVariant: this.previewVariant,
      updatedAt: new Date().toISOString(),
    };
    const snapshot = this.current();
    for (const listener of this.listeners) listener(snapshot);
    return snapshot;
  }

  private readPreview() {
    try {
      const saved = this.storage.read<{ preview?: boolean; variant?: string }>(
        'damage-preview.json',
        { preview: false, variant: 'full' },
      );
      return {
        preview: saved.preview === true,
        variant:
          typeof saved.variant === 'string' && previewVariants.has(saved.variant)
            ? saved.variant
            : 'full',
      };
    } catch {
      return { preview: false, variant: 'full' };
    }
  }

  private readFallback() {
    try {
      if (!existsSync(this.fallbackPath)) return;
      const mtime = statSync(this.fallbackPath).mtimeMs;
      if (mtime <= this.fallbackMtime) return;
      this.fallbackMtime = mtime;
      const payload = JSON.parse(readFileSync(this.fallbackPath, 'utf8')) as unknown;
      this.accept(payload);
    } catch {
      // Повреждённый запасной файл пропускаем до следующей записи мода.
    }
  }
}
