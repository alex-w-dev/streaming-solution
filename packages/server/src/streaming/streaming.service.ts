import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { localObsConfig, Obs, type ObsConfig, type ObsStatus } from './obs';
import {
  Platforms,
  type PlatformConnection,
  type StreamPresence,
} from './platforms';
import { YoutubeStudio } from './youtube-studio';
import {
  isOAuth,
  oauthFailure,
  oauthLog,
  PlatformError,
} from './platforms/core';
import { Relay, type Format, type RelayConfig, streamAddress } from './relay';
import { Storage } from './storage';
import { Tunnel, type TunnelConfig } from './tunnel';

export const destinations = ['youtube', 'twitch', 'vk'] as const;
export type Destination = (typeof destinations)[number];
export const isDestination = (value: unknown): value is Destination =>
  destinations.some((name) => name === value);

export interface DestinationStatus {
  state: string;
  message?: string;
  url?: string;
}
type Phase = 'idle' | 'preparing' | 'starting' | 'live' | 'stopping' | 'error';

interface Prepared {
  title: string;
  description: string;
  tags: string[];
  category: string;
  coverId?: string;
  destinations: Destination[];
  ready: Destination[];
  failures: Partial<Record<Destination, string>>;
  youtubeStudio: boolean;
}
type Site = 'first' | 'singapore';

interface Job {
  id: string;
  site: Site;
}
interface Session {
  id: string;
  selected: Destination[];
  jobs: Partial<Record<Destination, Job[]>>;
  formats: Format[];
  ready: Destination[];
  finished: Destination[];
  failures: Partial<Record<Destination, string>>;
  stopping?: boolean;
}

const defaults: Record<Destination, string> = {
  youtube: 'rtmps://a.rtmps.youtube.com/live2',
  twitch: 'rtmp://live.twitch.tv/app',
  vk: '',
};

function text(value: unknown, max: number, name: string) {
  if (typeof value !== 'string' || value.length > max)
    throw new BadRequestException(
      `Проверьте поле «${name}» (до ${max} символов)`,
    );
  return value.trim();
}

function knownFailure(error: unknown, fallback: string) {
  return error instanceof Error && !/[:/]{2}|[\r\n]/.test(error.message)
    ? error.message
    : fallback;
}

@Injectable()
export class StreamingService implements OnModuleInit, OnModuleDestroy {
  readonly storage = new Storage();
  private readonly tunnelConfig = this.storage.read<TunnelConfig | null>(
    'ssh-tunnel.json',
    null,
  );
  private readonly tunnel =
    this.tunnelConfig &&
    new Tunnel({
      ...this.tunnelConfig,
      identityFile:
        this.tunnelConfig.identityFile &&
        resolve(this.storage.directory, this.tunnelConfig.identityFile),
    });
  private readonly obs = new Obs({
    ...localObsConfig(),
    ...this.storage.read<ObsConfig>('obs.json', {}),
    ...(process.env.OBS_WEBSOCKET_PASSWORD && {
      password: process.env.OBS_WEBSOCKET_PASSWORD,
    }),
  });
  private readonly relayConfig = this.storage.read<
    Partial<Record<Site, RelayConfig>>
  >('relay.json', {});
  private readonly relays = {
    first:
      this.relayConfig.first &&
      new Relay('FirstVDS', {
        ...this.relayConfig.first,
        ...(this.tunnel && { apiUrl: 'http://127.0.0.1:18080' }),
      }),
    singapore:
      this.relayConfig.singapore &&
      new Relay('Сингапур', {
        ...this.relayConfig.singapore,
        ...(this.tunnel && { apiUrl: 'http://127.0.0.1:18081' }),
      }),
  };
  private readonly accounts = this.storage.read<
    Record<string, PlatformConnection>
  >('connections.json', {});
  readonly platforms = new Platforms({
    load: () => this.accounts,
    save: (platform, patch) => this.saveAccount(platform, patch),
  });
  private readonly studio = new YoutubeStudio(this.storage.directory);
  private session = this.storage.read<Session | null>('session.json', null);
  private prepared = this.storage.read<Prepared | null>('prepared.json', null);
  private operation?: 'preparing' | 'starting' | 'stopping';
  private connectionBusy = false;
  private error?: string;
  private cachedObs: ObsStatus = {};
  private cachedStats: Partial<Record<Destination, DestinationStatus>> = {};
  private updating?: Promise<void>;
  private updatedAt = 0;
  private monitor?: NodeJS.Timeout;

  onModuleInit() {
    this.tunnel?.start();
    this.monitor = setInterval(() => {
      if (this.session && !this.session.stopping)
        void this.status().catch(() => undefined);
    }, 5000);
    this.monitor.unref();
  }

  onModuleDestroy() {
    clearInterval(this.monitor);
    this.tunnel?.stop();
    this.platforms.close();
  }

  private saveAccount(platform: string, patch: Partial<PlatformConnection>) {
    const updated = { ...this.accounts[platform], ...patch };
    this.storage.write('connections.json', {
      ...this.accounts,
      [platform]: updated,
    });
    this.accounts[platform] = updated;
  }

  private persist(session: Session | null) {
    this.storage.write('session.json', session);
    this.session = session;
  }

  private persistPrepared(prepared: Prepared | null) {
    this.storage.write('prepared.json', prepared);
    this.prepared = prepared;
  }

  private preparationReady(prepared: Prepared) {
    return prepared.destinations.every((platform) =>
      prepared.ready.includes(platform),
    );
  }

  private discardStalePreparation() {
    if (this.operation || this.session || !this.prepared) return;
    const pending = this.prepared.destinations.filter(
      (platform) =>
        !this.prepared?.ready.includes(platform) &&
        !this.prepared?.failures[platform],
    );
    if (!pending.length) return;
    const remaining = this.prepared.destinations.filter(
      (platform) => !pending.includes(platform),
    );
    if (!remaining.length) {
      this.persistPrepared(null);
      return;
    }
    this.persistPrepared({
      ...this.prepared,
      destinations: remaining,
      ready: this.prepared.ready.filter((platform) =>
        remaining.includes(platform),
      ),
      failures: Object.fromEntries(
        Object.entries(this.prepared.failures).filter(([platform]) =>
          remaining.includes(platform as Destination),
        ),
      ),
    });
  }

  private cachedPresence: Partial<Record<Destination, StreamPresence>> = {};
  private presenceAt = 0;

  private async refreshPresence() {
    if (Date.now() - this.presenceAt < 8000 && Object.keys(this.cachedPresence).length)
      return;
    const rows = await Promise.all(
      destinations.map(async (platform) => {
        const authorized = Boolean(
          this.accounts[platform]?.accessToken ||
            this.accounts[platform]?.refreshToken,
        );
        if (!authorized)
          return [
            platform,
            {
              exists: false,
              needsCreate: platform === 'youtube',
              canStart:
                platform !== 'youtube' && this.mediaConfigured(platform),
              message: 'Вход не выполнен',
            },
          ] as const;
        try {
          const found = await this.platforms.existing(platform);
          return [platform, found] as const;
        } catch (error) {
          return [
            platform,
            {
              exists: false,
              needsCreate: platform === 'youtube',
              canStart: platform !== 'youtube',
              message: knownFailure(error, 'Не удалось проверить эфир'),
            },
          ] as const;
        }
      }),
    );
    this.cachedPresence = Object.fromEntries(rows);
    this.presenceAt = Date.now();
    if (this.session || !this.prepared) return;
    let changed = false;
    for (const platform of this.prepared.destinations) {
      const found = this.cachedPresence[platform];
      const failure = this.prepared.failures[platform];
      const inspected =
        Boolean(found?.message) &&
        found?.message !== 'Вход не выполнен' &&
        !found?.message?.includes('нет ответа от API') &&
        !found?.message?.startsWith('Не удалось проверить');
      if (failure?.includes('нет ответа от API') && inspected) {
        delete this.prepared.failures[platform];
        changed = true;
      }
    }
    if (changed) this.persistPrepared(this.prepared);
  }

  private youtubeDualStreamReady() {
    return Boolean(
      this.prepared?.youtubeStudio &&
        this.prepared.ready.includes('youtube') &&
        !this.prepared.failures.youtube,
    );
  }

  private canStartPlatform(platform: Destination) {
    if (this.session?.ready.includes(platform)) return false;
    if (!this.mediaConfigured(platform)) return false;
    if (platform === 'youtube')
      return Boolean(
        this.youtubeDualStreamReady() &&
          (this.cachedPresence.youtube?.canStart ||
            this.prepared?.ready.includes('youtube')),
      );
    return true;
  }

  private samePreparation(
    prepared: Prepared,
    selected: Destination[],
    data: {
      title: string;
      description: string;
      tags: string[];
      category: string;
    },
    coverId?: string,
  ) {
    return (
      prepared.title === data.title &&
      prepared.description === data.description &&
      prepared.category === data.category &&
      prepared.coverId === coverId &&
      prepared.destinations.join() === selected.join() &&
      prepared.tags.join() === data.tags.join()
    );
  }

  private relay(site: Site) {
    const relay = this.relays[site];
    if (!relay)
      throw new Error(
        `${site === 'first' ? 'FirstVDS' : 'Сингапур'}: реле не настроено`,
      );
    return relay;
  }

  private mediaConfigured(platform: Destination) {
    const saved = this.accounts[platform] ?? {};
    return !!(
      (saved.ingest || (saved.key && (saved.url || defaults[platform]))) &&
      (platform !== 'youtube' || saved.verticalKey)
    );
  }

  connections() {
    return {
      destinations: Object.fromEntries(
        destinations.map((name) => {
          const saved = this.accounts[name] ?? {};
          return [
            name,
            {
              configured: this.mediaConfigured(name),
              authorized: !!(saved.accessToken || saved.refreshToken),
              imported: Boolean(saved.ingest),
              saved: {
                url: Boolean(saved.ingest?.url || saved.url),
                key: Boolean(saved.ingest?.key || saved.key),
                ...(name === 'youtube' && {
                  verticalUrl: Boolean(saved.verticalUrl),
                  verticalKey: Boolean(saved.verticalKey),
                  videoId: Boolean(saved.videoId || saved.preparedVideoId),
                }),
              },
            },
          ];
        }),
      ),
      oauth: Object.fromEntries(
        destinations.map((name) => [name, this.platforms.oauthAvailable(name)]),
      ),
    };
  }

  connectionValues(platform: string) {
    if (!isDestination(platform))
      throw new BadRequestException('Неизвестная площадка');
    const saved = this.accounts[platform] ?? {};
    return {
      url: saved.ingest?.url || saved.url || '',
      key: saved.ingest?.key || saved.key || '',
      ...(platform === 'youtube' && {
        verticalUrl: saved.verticalUrl || '',
        verticalKey: saved.verticalKey || '',
        videoId: saved.videoId || saved.preparedVideoId || '',
      }),
    };
  }

  async listCategories(platform: string, query = '') {
    if (!isDestination(platform))
      throw new BadRequestException('Неизвестная площадка');
    try {
      return {
        categories: await this.platforms.listCategories(
          platform,
          text(query || '', 100, 'Поиск'),
        ),
      };
    } catch (error) {
      if (error instanceof PlatformError)
        throw new BadRequestException(error.message);
      throw error;
    }
  }

  async activeStreams() {
    const platforms = await Promise.all(
      destinations.map(async (platform) => {
        try {
          return await this.platforms.activeDetails(platform);
        } catch (error) {
          return {
            platform,
            connected: Boolean(
              this.accounts[platform]?.accessToken ||
                this.accounts[platform]?.refreshToken,
            ),
            live: false,
            message: knownFailure(error, 'Не удалось получить состояние эфира'),
            supports: {
              description: platform === 'youtube',
              tags: platform === 'youtube' || platform === 'twitch',
              category: true,
              thumbnail: platform === 'youtube',
            },
          };
        }
      }),
    );
    return { platforms };
  }

  private activeMetadata(input: Record<string, unknown> | null) {
    if (!input || !Array.isArray(input.tags) || input.tags.length > 30)
      throw new BadRequestException('Укажите не более 30 тегов');
    const title = text(input.title, 150, 'Название');
    if (!title) throw new BadRequestException('Введите название стрима');
    const cover = input.coverId
      ? this.storage.loadCover(text(input.coverId, 50, 'Обложка'))
      : null;
    if (input.coverId && !cover)
      throw new NotFoundException(
        'Обложка больше недоступна, загрузите её заново',
      );
    return {
      data: {
        title,
        description: text(input.description ?? '', 5000, 'Описание'),
        tags: [
          ...new Set(
            input.tags.map((tag) => text(tag, 100, 'Тег')).filter(Boolean),
          ),
        ],
        category: text(input.category ?? '', 100, 'Категория'),
      },
      cover: cover ?? undefined,
      coverId:
        typeof input.coverId === 'string' && input.coverId
          ? input.coverId
          : undefined,
    };
  }

  async updateActiveStream(
    platform: string,
    input: Record<string, unknown> | null,
  ) {
    if (!isDestination(platform))
      throw new BadRequestException('Неизвестная площадка');
    const { data, cover } = this.activeMetadata(input);
    try {
      await this.platforms.updateMetadata(
        platform,
        data,
        platform === 'youtube' ? cover : undefined,
      );
    } catch (error) {
      if (error instanceof PlatformError)
        throw new BadRequestException(error.message);
      throw error;
    }
    const details = await this.platforms.activeDetails(platform);
    return { platform: details };
  }

  private platformOverrides(
    input: Record<string, unknown> | null,
    platform: Destination,
    fallback: { tags: string[]; category: string },
  ) {
    const entry =
      input &&
      typeof input.platforms === 'object' &&
      input.platforms &&
      typeof (input.platforms as Record<string, unknown>)[platform] === 'object'
        ? ((input.platforms as Record<string, Record<string, unknown>>)[
            platform
          ] ?? null)
        : null;
    const tags = Array.isArray(entry?.tags)
      ? [
          ...new Set(
            entry.tags.map((tag) => text(tag, 100, 'Тег')).filter(Boolean),
          ),
        ]
      : fallback.tags;
    const category =
      entry && 'category' in entry
        ? text(entry.category ?? '', 100, 'Категория')
        : fallback.category;
    return { tags, category };
  }

  async updateActiveStreams(input: Record<string, unknown> | null) {
    const selected =
      input && Array.isArray(input.destinations) && input.destinations.length
        ? [...new Set(input.destinations)].filter(isDestination)
        : [...destinations];
    if (!selected.length)
      throw new BadRequestException('Выберите хотя бы одну площадку');
    const { data, cover } = this.activeMetadata({
      ...input,
      tags: Array.isArray(input?.tags) ? input.tags : [],
    });
    const results = await Promise.all(
      selected.map(async (platform) => {
        try {
          const overrides = this.platformOverrides(input, platform, data);
          await this.platforms.updateMetadata(
            platform,
            {
              title: data.title,
              description: platform === 'youtube' ? data.description : '',
              tags: platform === 'vk' ? [] : overrides.tags,
              category: overrides.category,
            },
            platform === 'youtube' ? cover : undefined,
          );
          return [platform, { ok: true as const }] as const;
        } catch (error) {
          return [
            platform,
            {
              ok: false as const,
              error: knownFailure(error, 'Не удалось обновить эфир'),
            },
          ] as const;
        }
      }),
    );
    const platformsState = await this.activeStreams();
    return {
      results: Object.fromEntries(results),
      platforms: platformsState.platforms,
    };
  }

  private ensureConnectionsEditable() {
    if (this.session || this.operation)
      throw new ConflictException('Сначала завершите текущую сессию');
    if (this.connectionBusy)
      throw new ConflictException('Подключение уже обновляется');
  }

  private async updateConnection<T>(update: () => Promise<T>) {
    this.ensureConnectionsEditable();
    this.connectionBusy = true;
    try {
      return await update();
    } finally {
      this.connectionBusy = false;
    }
  }

  private async importIngest(platform: Destination) {
    const ingest = await this.platforms.ingest(platform);
    this.saveAccount(platform, { ingest });
  }

  async oauthCallback(platform: Destination, code: string, state: string) {
    return this.updateConnection(async () => {
      await this.platforms.callback(platform, code, state);
      try {
        await this.importIngest(platform);
        return true;
      } catch (error) {
        // A successful login still enables metadata and chat when import fails.
        oauthLog(
          `ingest import failed platform=${platform} ${oauthFailure(error)}`,
        );
        return false;
      }
    });
  }

  async endYoutubeBroadcasts() {
    return this.updateConnection(async () => {
      try {
        const result = await this.platforms.endYoutubeBroadcasts();
        const saved = this.accounts.youtube;
        const patch: Partial<PlatformConnection> = {};
        if (saved?.videoId && result.endedIds.includes(saved.videoId))
          patch.videoId = undefined;
        if (
          saved?.preparedVideoId &&
          result.endedIds.includes(saved.preparedVideoId)
        )
          patch.preparedVideoId = undefined;
        if (Object.keys(patch).length) this.saveAccount('youtube', patch);
        this.persistPrepared(null);
        return {
          completed: result.completed,
          deleted: result.deleted,
          remaining: result.remaining,
        };
      } catch (error) {
        throw new BadRequestException(
          error instanceof PlatformError
            ? error.message
            : 'Не удалось завершить эфиры YouTube',
        );
      }
    });
  }

  async syncConnection(platform: string) {
    if (!isOAuth(platform))
      throw new BadRequestException(
        'Для площадки нужен ручной ввод ключа и адреса',
      );
    return this.updateConnection(async () => {
      try {
        await this.importIngest(platform);
      } catch (error) {
        throw new BadRequestException(
          error instanceof PlatformError
            ? error.message
            : 'Не удалось сохранить параметры вещания',
        );
      }
      return this.connections();
    });
  }

  async loginYoutubeStudio() {
    return this.updateConnection(async () => {
      try {
        const channel = await this.platforms.youtubeChannel();
        await this.studio.login(channel);
      } catch (error) {
        throw new BadRequestException(
          error instanceof PlatformError
            ? error.message
            : 'Не удалось войти в YouTube Studio',
        );
      }
      return this.connections();
    });
  }

  configure(input: Record<string, unknown> | null) {
    const platform = input?.platform;
    if (!input || !isDestination(platform))
      throw new BadRequestException('Неизвестная площадка');
    this.ensureConnectionsEditable();
    const patch: Partial<PlatformConnection> = {};
    for (const field of [
      'url',
      'key',
      'verticalUrl',
      'verticalKey',
      'videoId',
    ] as const) {
      if (input[field] === undefined || input[field] === '') continue;
      const value = text(input[field], 1024, field);
      if (field === 'url' || field === 'verticalUrl') {
        try {
          const parsed = new URL(value);
          if (
            !['rtmp:', 'rtmps:'].includes(parsed.protocol) ||
            parsed.username ||
            parsed.password ||
            parsed.hash
          )
            throw new Error();
        } catch {
          throw new BadRequestException(
            'Адрес вещания должен начинаться с rtmp:// или rtmps://',
          );
        }
      } else if (field === 'videoId') {
        if (!/^[\w-]{11}$/.test(value))
          throw new BadRequestException(
            'Нужен ID эфира YouTube, не вся ссылка',
          );
      } else if (!value || /[\s/?#\\]/.test(value)) {
        throw new BadRequestException('Введите ключ потока отдельно от адреса');
      }
      patch[field] = value;
    }
    if (patch.key || patch.url) patch.ingest = undefined;
    this.saveAccount(platform, patch);
    this.persistPrepared(null);
    return this.connections();
  }

  private metadata(input: Record<string, unknown> | null) {
    if (
      !input ||
      !Array.isArray(input.destinations) ||
      !input.destinations.length ||
      !input.destinations.every(isDestination)
    )
      throw new BadRequestException('Выберите хотя бы одну площадку');
    if (!Array.isArray(input.tags) || input.tags.length > 30)
      throw new BadRequestException('Укажите не более 30 тегов');
    const title = text(input.title, 150, 'Название');
    if (!title) throw new BadRequestException('Введите название стрима');
    const cover = input.coverId
      ? this.storage.loadCover(text(input.coverId, 50, 'Обложка'))
      : null;
    if (input.coverId && !cover)
      throw new NotFoundException(
        'Обложка больше недоступна, загрузите её заново',
      );
    return {
      selected: [...new Set(input.destinations)],
      data: {
        title,
        description: text(input.description ?? '', 5000, 'Описание'),
        tags: [
          ...new Set(
            input.tags.map((tag) => text(tag, 100, 'Тег')).filter(Boolean),
          ),
        ],
        category: text(input.category ?? '', 100, 'Категория'),
      },
      cover: cover ?? undefined,
    };
  }

  private plan(platform: Destination, session: Session) {
    const saved = this.accounts[platform];
    const url = streamAddress(
      saved.ingest?.url || saved.url || defaults[platform],
      saved.ingest?.key || saved.key!,
    );
    const id = `panel-${session.id}-${platform}`;
    if (platform !== 'youtube') {
      return [{ id, site: 'first', format: 'horizontal', url } as const];
    }
    const sg = this.relay('singapore');
    return (['horizontal', 'vertical'] as const).flatMap((format) => [
      {
        id: `${id}-${format}-out`,
        site: 'singapore' as const,
        format,
        url:
          format === 'vertical'
            ? streamAddress(
                saved.verticalUrl || saved.url || defaults.youtube,
                saved.verticalKey!,
              )
            : url,
      },
      {
        id: `${id}-${format}-hop`,
        site: 'first' as const,
        format,
        url: sg.ingest(format),
      },
    ]);
  }

  async prepare(input: Record<string, unknown> | null) {
    if (this.operation) throw new ConflictException('Операция уже выполняется');
    if (this.connectionBusy)
      throw new ConflictException('Дождитесь обновления подключения');
    if (this.session)
      throw new ConflictException('Сначала завершите текущую сессию');
    const { selected, data, cover } = this.metadata(input);
    const coverId =
      typeof input?.coverId === 'string' && input.coverId
        ? input.coverId
        : undefined;
    this.operation = 'preparing';
    this.error = undefined;
    this.presenceAt = 0;
    const previous =
      this.prepared &&
      this.samePreparation(this.prepared, this.prepared.destinations, data, coverId)
        ? this.prepared
        : null;
    const prepared: Prepared = {
      ...data,
      ...(coverId && { coverId }),
      destinations: [...new Set([...(previous?.destinations ?? []), ...selected])],
      ready: previous?.ready.filter((platform) => !selected.includes(platform)) ?? [],
      failures: previous
        ? Object.fromEntries(
            Object.entries(previous.failures).filter(
              ([platform]) => !selected.includes(platform as Destination),
            ),
          )
        : {},
      youtubeStudio: selected.includes('youtube')
        ? false
        : (previous?.youtubeStudio ?? false),
    };
    this.persistPrepared(prepared);
    try {
      await Promise.all(
        selected.map(async (platform) => {
          try {
            const saved = this.accounts[platform] ?? {};
            const automaticYouTube =
              platform === 'youtube' &&
              Boolean(
                saved.ingest ||
                  (!saved.key && (saved.accessToken || saved.refreshToken)),
              );
            if (
              platform !== 'youtube' &&
              !this.mediaConfigured(platform) &&
              isOAuth(platform) &&
              (saved.accessToken || saved.refreshToken)
            )
              await this.importIngest(platform);
            if (platform === 'youtube' && automaticYouTube) {
              const ingest = await this.platforms.prepare(
                platform,
                data,
                cover,
                true,
                true,
              );
              if (ingest) this.saveAccount(platform, { ingest });
              if (saved.videoId || this.accounts.youtube?.preparedVideoId)
                this.saveAccount('youtube', {
                  videoId:
                    this.accounts.youtube?.videoId ||
                    this.accounts.youtube?.preparedVideoId,
                });
            } else {
              if (
                !this.mediaConfigured(platform) &&
                !(platform === 'youtube' && saved.verticalKey)
              )
                throw new Error('Укажите сервер и ключи в подключениях');
              await this.platforms.prepare(platform, data, cover, false, false);
            }
            if (!this.mediaConfigured(platform))
              throw new Error('Укажите сервер и ключи в подключениях');
            prepared.ready.push(platform);
          } catch (error) {
            prepared.failures[platform] = knownFailure(
              error,
              'Не удалось создать эфир на площадке',
            );
          } finally {
            this.persistPrepared(prepared);
          }
        }),
      );
      if (!prepared.ready.length)
        this.error = 'Эфир не создан. Проверьте подключения и площадки.';
    } finally {
      this.operation = undefined;
      this.updatedAt = 0;
    }
    return this.snapshot();
  }

  async confirmYoutubeVertical() {
    if (this.operation) throw new ConflictException('Операция уже выполняется');
    if (!this.prepared?.destinations.includes('youtube'))
      throw new BadRequestException('Сначала создайте эфир YouTube');
    if (!this.prepared.ready.includes('youtube'))
      throw new BadRequestException(
        this.prepared.failures.youtube ?? 'Эфир YouTube ещё не создан',
      );
    if (!this.accounts.youtube?.verticalKey)
      throw new BadRequestException('Сначала сохраните вертикальный ключ');
    this.prepared.youtubeStudio = true;
    this.persistPrepared(this.prepared);
    this.updatedAt = 0;
    return this.snapshot();
  }

  markYoutubeVerticalReady() {
    if (this.operation) throw new ConflictException('Операция уже выполняется');
    if (!this.prepared?.destinations.includes('youtube'))
      throw new BadRequestException('Сначала создайте эфир YouTube');
    if (!this.prepared.ready.includes('youtube'))
      throw new BadRequestException(
        this.prepared.failures.youtube ?? 'Эфир YouTube ещё не создан',
      );
    if (!this.accounts.youtube?.verticalKey)
      throw new BadRequestException('Сначала сохраните вертикальный ключ');
    this.prepared.youtubeStudio = true;
    this.persistPrepared(this.prepared);
    return this.snapshot();
  }

  private async ensurePlatformsReady(
    selected: Destination[],
    data: {
      title: string;
      description: string;
      tags: string[];
      category: string;
    },
    coverId?: string,
  ) {
    await this.refreshPresence();
    for (const platform of selected) {
      if (platform === 'youtube') {
        const found = await this.platforms.existing('youtube').catch(() => null);
        if (found) this.cachedPresence.youtube = found;
        if (!found?.canStart && !this.prepared?.ready.includes('youtube'))
          throw new ConflictException(
            found?.message ?? 'Сначала создайте эфир YouTube',
          );
        if (!this.youtubeDualStreamReady())
          throw new ConflictException(
            'Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream',
          );
        if (found?.videoId)
          this.saveAccount('youtube', { videoId: found.videoId });
      } else if (!this.mediaConfigured(platform) && isOAuth(platform)) {
        await this.importIngest(platform);
      }
      if (!this.mediaConfigured(platform))
        throw new ConflictException('Укажите сервер и ключи в подключениях');
      if (platform !== 'youtube')
        await this.platforms.prepare(platform, data);
    }
    const prepared: Prepared = this.prepared &&
      this.samePreparation(this.prepared, this.prepared.destinations, data, coverId)
      ? this.prepared
      : {
          ...data,
          ...(coverId && { coverId }),
          destinations: [],
          ready: [],
          failures: {},
          youtubeStudio: this.prepared?.youtubeStudio ?? false,
        };
    prepared.destinations = [...new Set([...prepared.destinations, ...selected])];
    for (const platform of selected)
      if (!prepared.ready.includes(platform)) prepared.ready.push(platform);
    this.persistPrepared(prepared);
  }

  private pause(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async recoverYoutubeDualStream() {
    if (process.env.NODE_ENV === 'test') return;
    for (let attempt = 0; attempt < 5; attempt++) {
      const status = await this.platforms.verify('youtube').catch(() => undefined);
      if (status?.state === 'live') return;
      await this.pause(2000);
    }
    try {
      await this.obs.set('vertical', false);
      await this.pause(3000);
      await this.obs.set('vertical', true);
    } catch {
      /* Dual Stream can still go live without restarting the vertical output. */
    }
  }

  private async startPlatform(session: Session, platform: Destination) {
    try {
      if (!this.mediaConfigured(platform))
        throw new Error('Укажите сервер и ключи в подключениях');
      if (platform === 'youtube' && this.cachedObs.vertical === undefined)
        throw new Error(this.cachedObs.error ?? 'Aitum Vertical недоступен');
      if (platform === 'youtube') await this.relay('singapore').check();
      const plan = this.plan(platform, session);
      session.jobs[platform] = plan.map(({ id, site }) => ({ id, site }));
      this.persist(session);
      const results = await Promise.allSettled(
        plan.map((job) => this.relay(job.site).start(job.id, job.format, job.url)),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      if (!session.ready.includes(platform)) session.ready.push(platform);
      if (!session.selected.includes(platform)) session.selected.push(platform);
    } catch (error) {
      session.failures[platform] = knownFailure(
        error,
        'Не удалось подготовить площадку',
      );
      try {
        await this.removeJobs(session, platform);
      } catch {
        /* Retry cleanup on stop. */
      }
    } finally {
      this.persist(session);
    }
  }

  private async attachPlatform(
    platform: Destination,
    data: {
      title: string;
      description: string;
      tags: string[];
      category: string;
    },
    coverId?: string,
  ) {
    const session = this.session;
    if (!session) throw new ConflictException('Сессия ещё не запущена');
    if (session.ready.includes(platform)) return this.snapshot();
    this.operation = 'starting';
    this.error = undefined;
    try {
      await this.ensurePlatformsReady([platform], data, coverId);
      this.cachedObs = await this.obs.status();
      await this.startPlatform(session, platform);
      if (!session.ready.includes(platform))
        throw new Error(
          session.failures[platform] ?? 'Не удалось запустить площадку',
        );
      if (!session.formats.includes('horizontal')) {
        session.formats.push('horizontal');
        this.persist(session);
        await this.obs.set('horizontal', true);
      }
      if (platform === 'youtube' && !session.formats.includes('vertical')) {
        session.formats.push('vertical');
        this.persist(session);
        try {
          await this.obs.set('vertical', true);
          await this.recoverYoutubeDualStream();
        } catch (error) {
          session.failures.youtube = knownFailure(
            error,
            'Не удалось запустить вертикаль',
          );
          session.ready = session.ready.filter((name) => name !== 'youtube');
          this.persist(session);
          await this.removeJobs(session, 'youtube').catch(() => undefined);
          throw error;
        }
      }
    } catch (error) {
      this.error = knownFailure(error, 'Не удалось запустить площадку');
    } finally {
      this.operation = undefined;
      this.updatedAt = 0;
    }
    return this.snapshot();
  }

  async start(input: Record<string, unknown> | null) {
    if (this.operation) throw new ConflictException('Операция уже выполняется');
    if (this.connectionBusy)
      throw new ConflictException('Дождитесь обновления подключения');
    const platform = isDestination(input?.platform) ? input.platform : undefined;
    const { selected: requested, data } = this.metadata(
      platform ? { ...input, destinations: [platform] } : input,
    );
    const selected = platform ? [platform] : requested;
    const coverId =
      typeof input?.coverId === 'string' && input.coverId
        ? input.coverId
        : undefined;
    if (this.session) {
      if (!platform) return this.snapshot();
      return this.attachPlatform(platform, data, coverId);
    }
    await this.ensurePlatformsReady(selected, data, coverId);
    if (selected.includes('youtube') && !this.youtubeDualStreamReady())
      throw new ConflictException(
        'Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream',
      );
    if (!selected.every((name) => this.canStartPlatform(name)))
      throw new ConflictException(
        'Сначала создайте эфир на выбранных площадках и дождитесь готовности',
      );
    this.operation = 'starting';
    this.error = undefined;
    this.cachedStats = {};
    try {
      const session: Session = {
        id: randomUUID(),
        selected,
        jobs: {},
        formats: [],
        ready: [],
        finished: [],
        failures: {},
      };
      this.cachedObs = await this.obs.status();
      if (this.cachedObs.horizontal === undefined)
        throw new Error(this.cachedObs.error ?? 'OBS недоступен');
      if (this.cachedObs.horizontal || this.cachedObs.vertical)
        throw new Error(
          'В OBS уже активна отдача. Остановите её перед управлением из панели.',
        );
      await this.relay('first').check();
      this.persist(session);
      await Promise.all(selected.map((name) => this.startPlatform(session, name)));
      if (!session.ready.length)
        throw new Error('Нет готовых площадок. Проверьте подключения.');
      session.formats.push('horizontal');
      this.persist(session);
      await this.obs.set('horizontal', true);
      if (session.ready.includes('youtube')) {
        session.formats.push('vertical');
        this.persist(session);
        try {
          await this.obs.set('vertical', true);
          await this.recoverYoutubeDualStream();
        } catch (error) {
          session.failures.youtube = knownFailure(
            error,
            'Не удалось запустить вертикаль',
          );
          session.ready = session.ready.filter(
            (name) => name !== 'youtube',
          );
          this.persist(session);
          await this.removeJobs(session, 'youtube').catch(() => undefined);
          if (!session.ready.length) throw error;
        }
      }
    } catch (error) {
      this.error = knownFailure(error, 'Не удалось запустить стрим');
      if (this.session) {
        this.cachedStats = this.failureStatuses(this.session);
        await this.cleanup(this.session);
      }
    } finally {
      this.operation = undefined;
      this.updatedAt = 0;
    }
    return this.snapshot();
  }

  private async removeJobs(session: Session, platform: Destination) {
    const results = await Promise.allSettled(
      (session.jobs[platform] ?? []).map(async (job) =>
        this.relay(job.site).stop(job.id),
      ),
    );
    if (results.some((result) => result.status === 'rejected'))
      throw new Error('Не удалось остановить выходы. Повторите завершение.');
    delete session.jobs[platform];
  }

  private async cleanup(session: Session) {
    session.stopping = true;
    this.persist(session);
    const results = await Promise.allSettled([
      ...session.formats.map(async (format) => {
        await this.obs.set(format, false);
        session.formats = session.formats.filter((value) => value !== format);
        this.persist(session);
      }),
      ...session.selected.map(async (platform) => {
        await this.removeJobs(session, platform);
        if (
          !session.finished.includes(platform) &&
          session.ready.includes(platform)
        ) {
          await this.platforms.stop(platform);
          session.finished.push(platform);
        }
        this.persist(session);
      }),
    ]);
    if (results.some((result) => result.status === 'rejected')) {
      this.error =
        'Не все выходы или эфиры удалось завершить. Повторите завершение.';
      return;
    }
    this.persist(null);
  }

  async stop() {
    if (this.operation) throw new ConflictException('Операция уже выполняется');
    this.operation = 'stopping';
    this.error = undefined;
    try {
      if (this.session) await this.cleanup(this.session);
      if (!this.session) {
        this.cachedStats = {};
        this.persistPrepared(null);
      }
    } finally {
      this.operation = undefined;
      this.updatedAt = 0;
    }
    return this.snapshot();
  }

  private failureStatuses(session: Session | null) {
    return Object.fromEntries(
      Object.entries(session?.failures ?? {}).map(([platform, message]) => [
        platform,
        { state: 'error', message },
      ]),
    );
  }

  private snapshot() {
    const phase: Phase =
      this.operation ??
      (this.error || this.session?.stopping
        ? 'error'
        : this.session?.ready.length
          ? 'live'
          : this.session
            ? 'error'
            : 'idle');
    return {
      phase,
      obs: this.cachedObs,
      destinations: {
        ...this.cachedStats,
        ...this.failureStatuses(this.session),
      },
      error: this.error,
      readiness: Object.fromEntries(
        destinations.map((platform) => {
          const found = this.cachedPresence[platform];
          return [
            platform,
            {
              exists: Boolean(found?.exists),
              needsCreate: found?.needsCreate ?? platform === 'youtube',
              canCreate:
                !this.operation &&
                !this.session &&
                Boolean(
                  this.accounts[platform]?.accessToken ||
                    this.accounts[platform]?.refreshToken ||
                    this.mediaConfigured(platform),
                ),
              canStart: this.canStartPlatform(platform),
              live: Boolean(found?.live),
              message:
                platform === 'youtube' &&
                Boolean(found?.canStart || this.prepared?.ready.includes('youtube')) &&
                !this.youtubeDualStreamReady()
                  ? 'Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream'
                  : found?.message,
              url: found?.url,
              videoId: found?.videoId,
              title: found?.title,
            },
          ];
        }),
      ),
      prepared: this.prepared && {
        ready: this.preparationReady(this.prepared),
        title: this.prepared.title,
        description: this.prepared.description,
        tags: this.prepared.tags,
        category: this.prepared.category,
        coverId: this.prepared.coverId ?? '',
        destinations: this.prepared.destinations,
        youtubeStudio: this.prepared.youtubeStudio,
        platforms: Object.fromEntries(
          this.prepared.destinations.map((platform) => [
            platform,
            this.prepared?.failures[platform]
              ? {
                  state: 'error',
                  message: this.prepared.failures[platform],
                }
              : this.prepared?.ready.includes(platform)
                ? {
                    state: 'ready',
                    message:
                      platform === 'youtube' && !this.prepared.youtubeStudio
                        ? 'Эфир создан. Откройте его в YouTube Studio и включите вертикальный Encoder, затем запускайте эфир.'
                        : 'Эфир создан',
                    ...(platform === 'youtube' &&
                      this.accounts.youtube?.preparedVideoId && {
                        url: `https://studio.youtube.com/video/${this.accounts.youtube.preparedVideoId}/livestreaming`,
                      }),
                  }
                : { state: 'waiting' },
          ]),
        ),
      },
    };
  }

  async status() {
    this.discardStalePreparation();
    if (this.updating || this.operation || Date.now() - this.updatedAt < 4000)
      return this.snapshot();
    const session = this.session;
    this.updating = (async () => {
      this.cachedObs = await this.obs.status();
      if (!this.operation) await this.refreshPresence();
      if (
        !session ||
        session.stopping ||
        this.operation ||
        session !== this.session
      )
        return;
      const rows = await Promise.all(
        session.ready.map(
          async (platform): Promise<[Destination, DestinationStatus]> => {
            try {
              const signals = await Promise.all(
                (session.jobs[platform] ?? []).map((job) =>
                  this.relay(job.site).sending(job.id),
                ),
              );
              if (!signals.length || !signals.every(Boolean))
                return [platform, { state: 'waiting' }];
              const actual = await this.platforms.verify(platform);
              if (actual.state === 'live' || actual.state === 'manual')
                return [platform, actual];
              return [platform, { ...actual, state: 'sending' }];
            } catch (error) {
              return [
                platform,
                {
                  state: 'error',
                  message: knownFailure(error, 'Не удалось проверить статус'),
                },
              ];
            }
          },
        ),
      );
      if (!this.operation && session === this.session)
        this.cachedStats = Object.fromEntries(rows);
    })().finally(() => {
      this.updating = undefined;
      this.updatedAt = Date.now();
    });
    await this.updating;
    this.discardStalePreparation();
    return this.snapshot();
  }
}
