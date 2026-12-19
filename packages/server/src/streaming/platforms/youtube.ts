import { ChatRing, pause, timestamp } from './chat';
import {
  type ActiveStreamDetails,
  type CategoryOption,
  type Cover,
  encoderIngest,
  endpoint,
  json,
  type Metadata,
  OAuth,
  PlatformError,
  type PlatformStatus,
  type StreamPresence,
} from './core';

const api = 'https://www.googleapis.com/youtube/v3/';
const studio = 'https://studio.youtube.com/';
const parts = 'id,snippet,status,contentDetails';
const idPattern = /^[\w-]{11}$/;
const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;
export const youtubeVerticalStream = 'Streaming panel vertical';
const youtubeHorizontalStream = 'Streaming panel horizontal';
const lifecycle = (broadcast: Broadcast) => broadcast.status?.lifeCycleStatus;
const unfinished = (broadcast: Broadcast) =>
  [
    'created',
    'ready',
    'testStarting',
    'testing',
    'liveStarting',
    'live',
  ].includes(lifecycle(broadcast) ?? '');

interface Page<T> {
  items?: T[];
  nextPageToken?: string;
}

interface Broadcast {
  id: string;
  snippet?: { liveChatId?: string };
  status?: { lifeCycleStatus?: string };
  contentDetails?: {
    boundStreamId?: string;
    enableAutoStart?: boolean;
    enableAutoStop?: boolean;
    monitorStream?: { enableMonitorStream?: boolean };
  };
}

interface Stream {
  id: string;
  snippet?: { title?: string };
  cdn?: {
    ingestionType?: string;
    ingestionInfo?: {
      streamName?: string;
      ingestionAddress?: string;
      rtmpsIngestionAddress?: string;
    };
  };
  status?: { streamStatus?: string };
}

interface Video {
  id: string;
  snippet: {
    categoryId: string;
    title?: string;
    description?: string;
    tags?: string[];
    defaultLanguage?: string;
    defaultAudioLanguage?: string;
    thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
  };
}

interface YouTubeMessage {
  id: string;
  authorDetails?: { displayName?: string };
  snippet?: {
    type?: string;
    displayMessage?: string;
    publishedAt?: string;
  };
}

interface ChatPage extends Page<YouTubeMessage> {
  pollingIntervalMillis?: number;
  offlineAt?: string;
}

export class YouTube {
  private generation = 0;

  constructor(
    private readonly oauth: OAuth,
    private readonly chat: ChatRing,
    private readonly save: (videoId: string | undefined) => void,
    private readonly saveConnection: (
      patch: Partial<{
        videoId: string;
        verticalUrl: string;
        verticalKey: string;
      }>,
    ) => void = () => undefined,
  ) {}

  private call<T>(
    operation: string,
    path: string,
    query: Record<string, string>,
    init?: RequestInit,
  ) {
    return this.oauth.call<T>(
      'youtube',
      operation,
      endpoint(api, path, query),
      init,
    );
  }

  async channel() {
    const result = await this.call<Page<{ id: string; snippet?: { title?: string } }>>(
      'канал аккаунта',
      'channels',
      { part: 'id,snippet', mine: 'true' },
    );
    const channel = result.items?.[0];
    if (!channel?.id)
      throw new PlatformError('YouTube: не удалось определить канал аккаунта');
    return { id: channel.id, title: channel.snippet?.title || channel.id };
  }

  async listCategories(query = ''): Promise<CategoryOption[]> {
    if (!this.connected())
      throw new PlatformError('YouTube: сначала войдите через YouTube');
    const result = await this.call<
      Page<{
        id: string;
        snippet?: { title?: string; assignable?: boolean };
      }>
    >('список категорий', 'videoCategories', {
      part: 'snippet',
      regionCode: 'RU',
      hl: 'ru',
    });
    const needle = query.trim().toLowerCase();
    return (result.items ?? [])
      .filter((item) => item.snippet?.assignable !== false && item.id)
      .map((item) => ({
        id: item.id,
        name: item.snippet?.title || item.id,
      }))
      .filter(
        (item) =>
          !needle ||
          item.name.toLowerCase().includes(needle) ||
          item.id.includes(needle),
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  private async get(id: string) {
    if (!idPattern.test(id))
      throw new PlatformError('YouTube: нужен ID эфира из Studio');
    const result = await this.call<Page<Broadcast>>(
      'проверка эфира',
      'liveBroadcasts',
      {
        part: parts,
        id,
        broadcastType: 'all',
      },
    );
    const broadcast = result.items?.find((item) => item.id === id);
    if (!broadcast)
      throw new PlatformError('YouTube: эфир не найден у подключённого канала');
    return broadcast;
  }

  private async candidates(status: 'active' | 'upcoming') {
    const items: Broadcast[] = [];
    const pages = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page: Page<Broadcast> = await this.call(
        'поиск эфира',
        'liveBroadcasts',
        {
          part: parts,
          broadcastStatus: status,
          broadcastType: 'all',
          maxResults: '50',
          ...(pageToken && { pageToken }),
        },
      );
      items.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
      if (pageToken) {
        if (pages.has(pageToken) || pages.size >= 4)
          throw new PlatformError(
            'YouTube: слишком много эфиров, укажите ID из Studio',
          );
        pages.add(pageToken);
      }
    } while (pageToken);
    return items.filter(
      (item) => idPattern.test(item.id) && item.contentDetails?.boundStreamId,
    );
  }

  private async listed(status: 'active' | 'upcoming') {
    const items: Broadcast[] = [];
    const pages = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page: Page<Broadcast> = await this.call(
        'поиск эфира',
        'liveBroadcasts',
        {
          part: parts,
          broadcastStatus: status,
          broadcastType: 'all',
          maxResults: '50',
          ...(pageToken && { pageToken }),
        },
      );
      items.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
      if (pageToken) {
        if (pages.has(pageToken) || pages.size >= 4)
          throw new PlatformError(
            'YouTube: слишком много эфиров, завершите их в Studio',
          );
        pages.add(pageToken);
      }
    } while (pageToken);
    return items.filter((item) => idPattern.test(item.id));
  }

  async endOldBroadcasts() {
    const found = new Map<string, Broadcast>();
    for (const status of ['active', 'upcoming'] as const)
      for (const item of await this.listed(status)) found.set(item.id, item);
    let completed = 0;
    let deleted = 0;
    const endedIds: string[] = [];
    for (const item of found.values()) {
      const status = lifecycle(item) ?? '';
      try {
        if (['live', 'liveStarting', 'testing'].includes(status)) {
          await this.transition(item.id, 'complete');
          completed += 1;
        } else {
          await this.call(
            'удаление эфира',
            'liveBroadcasts',
            { id: item.id },
            { method: 'DELETE' },
          );
          deleted += 1;
        }
        endedIds.push(item.id);
      } catch (error) {
        if (!(error instanceof PlatformError)) throw error;
      }
    }
    const remaining = [
      ...(await this.listed('active')),
      ...(await this.listed('upcoming')),
    ].length;
    if (remaining)
      throw new PlatformError(
        `YouTube: завершено ${completed}, удалено ${deleted}, осталось ${remaining}`,
      );
    return { completed, deleted, remaining, endedIds };
  }

  private async bindHorizontal(broadcast: Broadcast) {
    if (broadcast.contentDetails?.boundStreamId) return broadcast;
    const stream = await this.ensureStream(youtubeHorizontalStream);
    const bound = await this.call<Broadcast>(
      'привязка потока',
      'liveBroadcasts/bind',
      { part: parts, id: broadcast.id, streamId: stream.id },
      { method: 'POST' },
    );
    if (!bound.contentDetails?.boundStreamId)
      throw new PlatformError('YouTube: эфир создан, но поток не привязан');
    return bound;
  }

  private async select(automatic = false) {
    const { videoId, key: manualKey } = this.oauth.credentials('youtube');
    const key = automatic ? undefined : manualKey;
    if (videoId) {
      try {
        let broadcast = await this.get(videoId);
        if (unfinished(broadcast)) {
          const streamId = broadcast.contentDetails?.boundStreamId;
          if (key && streamId) {
            const streams = await this.call<Page<Stream>>(
              'проверка ключа подготовленного эфира',
              'liveStreams',
              { part: 'id,cdn', id: streamId },
            );
            if (
              !streams.items?.some(
                (stream) =>
                  stream.id === streamId &&
                  stream.cdn?.ingestionInfo?.streamName === key,
              )
            )
              throw new PlatformError(
                'YouTube: основной ключ не совпадает с ключом указанного эфира',
              );
          }
          if (automatic) broadcast = await this.bindHorizontal(broadcast);
          return broadcast;
        }
      } catch (error) {
        if (
          error instanceof PlatformError &&
          error.message.includes('основной ключ')
        )
          throw error;
        if (!(error instanceof PlatformError)) throw error;
      }
      this.saveConnection({ videoId: undefined });
    }
    const statuses = automatic
      ? (['upcoming'] as const)
      : (['active', 'upcoming'] as const);
    for (const status of statuses) {
      let candidates = await this.candidates(status);
      if (key && candidates.length) {
        const ids = [
          ...new Set(
            candidates.map((item) => item.contentDetails!.boundStreamId!),
          ),
        ];
        const matching = new Set<string>();
        for (let i = 0; i < ids.length; i += 50) {
          const result = await this.call<Page<Stream>>(
            'поиск связанного потока',
            'liveStreams',
            {
              part: 'id,cdn',
              id: ids.slice(i, i + 50).join(','),
            },
          );
          for (const stream of result.items ?? [])
            if (stream.cdn?.ingestionInfo?.streamName === key)
              matching.add(stream.id);
        }
        candidates = candidates.filter((item) =>
          matching.has(item.contentDetails!.boundStreamId!),
        );
      }
      if (candidates.length === 1)
        return automatic
          ? await this.bindHorizontal(candidates[0])
          : candidates[0];
      if (candidates.length > 1)
        throw new PlatformError(
          'YouTube: найдено несколько подходящих эфиров, укажите ID из Studio',
        );
    }
    throw new PlatformError(
      'YouTube: подготовьте эфир Dual Stream в Studio и укажите его ID',
    );
  }

  private async preparedBroadcast(automatic: boolean) {
    let broadcast = await this.select(automatic);
    if (automatic && unfinished(broadcast))
      broadcast = await this.bindHorizontal(broadcast);
    const streamId = broadcast.contentDetails?.boundStreamId;
    if (!streamId || !unfinished(broadcast))
      throw new PlatformError(
        'YouTube: в Studio нужен незавершённый эфир с привязанным энкодером',
      );
    return { broadcast, streamId };
  }

  private connected() {
    const { accessToken, refreshToken } = this.oauth.credentials('youtube');
    return Boolean(accessToken || refreshToken);
  }

  private async findUnfinished(): Promise<
    | { ok: true; broadcast: Broadcast }
    | { ok: false; presence: StreamPresence }
  > {
    const saved = this.oauth.credentials('youtube');
    const found = new Map<string, Broadcast>();
    for (const status of ['active', 'upcoming'] as const)
      for (const item of await this.listed(status)) found.set(item.id, item);
    const broadcasts = [...found.values()].filter((item) => unfinished(item));
    const preferred = saved.videoId || saved.preparedVideoId;
    let broadcast =
      (preferred && broadcasts.find((item) => item.id === preferred)) ||
      undefined;
    if (!broadcast && preferred) {
      try {
        const item = await this.get(preferred);
        if (unfinished(item)) broadcast = item;
      } catch {
        broadcast = undefined;
      }
    }
    const bound = broadcasts.filter(
      (item) => item.contentDetails?.boundStreamId,
    );
    if (!broadcast && bound.length === 1) broadcast = bound[0];
    if (!broadcast && broadcasts.length === 1) broadcast = broadcasts[0];
    if (!broadcast && (bound.length > 1 || broadcasts.length > 1))
      return {
        ok: false,
        presence: {
          exists: true,
          needsCreate: false,
          canStart: false,
          message:
            'YouTube: найдено несколько эфиров. Завершите лишние или укажите ID.',
          url: studio,
        },
      };
    if (!broadcast)
      return {
        ok: false,
        presence: {
          exists: false,
          needsCreate: true,
          canStart: false,
          message: 'На YouTube ещё нет подготовленного эфира',
        },
      };
    return { ok: true, broadcast };
  }

  async existing(): Promise<StreamPresence> {
    const found = await this.findUnfinished();
    if (!found.ok) return found.presence;
    const { broadcast } = found;
    this.saveConnection({ videoId: broadcast.id });
    this.save(broadcast.id);
    const live = lifecycle(broadcast) === 'live';
    return {
      exists: true,
      needsCreate: false,
      canStart: Boolean(broadcast.contentDetails?.boundStreamId),
      live,
      videoId: broadcast.id,
      message: live
        ? 'На YouTube уже идёт эфир'
        : 'На YouTube уже есть подготовленный эфир',
      url: `https://studio.youtube.com/video/${broadcast.id}/livestreaming`,
    };
  }

  async activeDetails(): Promise<ActiveStreamDetails> {
    const supports = {
      description: true,
      tags: true,
      category: true,
      thumbnail: true,
    } as const;
    if (!this.connected())
      return {
        platform: 'youtube',
        connected: false,
        live: false,
        message: 'Сначала войдите через YouTube',
        supports,
      };
    const found = await this.findUnfinished();
    if (!found.ok)
      return {
        platform: 'youtube',
        connected: true,
        live: false,
        message: found.presence.message,
        url: found.presence.url,
        supports,
      };
    const { broadcast } = found;
    const live = lifecycle(broadcast) === 'live';
    const result = await this.call<Page<Video>>(
      'чтение метаданных видео',
      'videos',
      { part: 'snippet', id: broadcast.id },
    );
    const snippet = result.items?.find(
      (item) => item.id === broadcast.id,
    )?.snippet;
    return {
      platform: 'youtube',
      connected: true,
      live,
      videoId: broadcast.id,
      title: snippet?.title,
      description: snippet?.description,
      tags: snippet?.tags ?? [],
      category: snippet?.categoryId,
      thumbnailUrl:
        snippet?.thumbnails?.high?.url || snippet?.thumbnails?.medium?.url,
      message: live
        ? 'На YouTube уже идёт эфир'
        : 'На YouTube есть незавершённый эфир',
      url: watch(broadcast.id),
      supports,
    };
  }

  private validateMetadata(metadata: Metadata, cover?: Cover) {
    if ([...metadata.title].length > 100)
      throw new PlatformError(
        'YouTube: название должно быть не длиннее 100 символов',
      );
    if (Buffer.byteLength(metadata.description) > 5000)
      throw new PlatformError(
        'YouTube: описание должно занимать не более 5000 байт',
      );
    if (
      metadata.tags
        .map((tag) => (tag.includes(' ') ? `"${tag}"` : tag))
        .join(',').length > 500
    )
      throw new PlatformError(
        'YouTube: теги должны занимать не более 500 символов',
      );
    if (
      cover &&
      (cover.body.length > 2 * 1024 * 1024 ||
        !/^image\/(?:jpeg|png)$/.test(cover.type))
    )
      throw new PlatformError(
        'YouTube: нужна обложка JPEG или PNG размером до 2 МБ',
      );
  }

  private async writeMetadata(
    broadcastId: string,
    metadata: Metadata,
    cover?: Cover,
  ) {
    const result = await this.call<Page<Video>>(
      'чтение метаданных видео',
      'videos',
      { part: 'snippet', id: broadcastId },
    );
    const existing = result.items?.find(
      (item) => item.id === broadcastId,
    )?.snippet;
    if (!existing?.categoryId)
      throw new PlatformError(
        'YouTube: не удалось прочитать категорию подготовленного видео',
      );
    const requested = metadata.category.trim();
    const categoryId =
      requested && /^\d+$/.test(requested) ? requested : existing.categoryId;
    await this.call(
      'сохранение метаданных видео',
      'videos',
      { part: 'snippet' },
      json('PUT', {
        id: broadcastId,
        snippet: {
          categoryId,
          defaultLanguage: existing.defaultLanguage,
          defaultAudioLanguage: existing.defaultAudioLanguage,
          title: metadata.title,
          description: metadata.description,
          tags: metadata.tags,
        },
      }),
    );
    if (cover) {
      const url = endpoint(
        'https://www.googleapis.com/upload/youtube/v3/',
        'thumbnails/set',
        { videoId: broadcastId, uploadType: 'media' },
      );
      await this.oauth.call('youtube', 'загрузка обложки', url, {
        method: 'POST',
        body: new Uint8Array(cover.body),
        headers: { 'Content-Type': cover.type },
      });
    }
  }

  async updateMetadata(metadata: Metadata, cover?: Cover) {
    if (!this.connected())
      throw new PlatformError('YouTube: сначала войдите через YouTube');
    this.validateMetadata(metadata, cover);
    const found = await this.findUnfinished();
    if (!found.ok)
      throw new PlatformError(
        found.presence.message || 'YouTube: нет активного эфира для обновления',
      );
    await this.writeMetadata(found.broadcast.id, metadata, cover);
    this.saveConnection({ videoId: found.broadcast.id });
    this.save(found.broadcast.id);
  }

  async ingest() {
    try {
      const { broadcast, streamId } = await this.preparedBroadcast(true);
      this.saveConnection({ videoId: broadcast.id });
      return this.streamIngest(streamId);
    } catch (error) {
      if (
        !(error instanceof PlatformError) ||
        !error.message.includes('подготовьте эфир')
      )
        throw error;
      const stream = await this.ensureStream(youtubeHorizontalStream);
      return this.streamIngest(stream.id);
    }
  }

  private async streamIngest(id: string) {
    const streams = await this.call<Page<Stream>>(
      'получение параметров вещания',
      'liveStreams',
      { part: 'id,cdn', id },
    );
    const cdn = streams.items?.find((stream) => stream.id === id)?.cdn;
    const info = cdn?.ingestionInfo;
    return encoderIngest(
      'youtube',
      cdn?.ingestionType === 'rtmp'
        ? info?.rtmpsIngestionAddress || info?.ingestionAddress
        : undefined,
      info?.streamName,
    );
  }

  private async streamByTitle(title: string) {
    const page = await this.call<Page<Stream>>('поиск потока', 'liveStreams', {
      part: 'id,snippet,cdn,status',
      mine: 'true',
      maxResults: '50',
    });
    return page.items?.find((item) => item.snippet?.title === title);
  }

  private async streamActive(id: string) {
    const result = await this.call<Page<Stream>>(
      'проверка сигнала энкодера',
      'liveStreams',
      { id, part: 'id,status' },
    );
    return Boolean(
      result.items?.some(
        (stream) =>
          stream.id === id && stream.status?.streamStatus === 'active',
      ),
    );
  }

  private async ensureStream(title: string) {
    const existing = await this.streamByTitle(title);
    if (existing?.id) return existing;
    const created = await this.call<Stream>(
      'создание потока',
      'liveStreams',
      { part: 'snippet,cdn,contentDetails' },
      json('POST', {
        snippet: { title },
        cdn: {
          frameRate: 'variable',
          ingestionType: 'rtmp',
          resolution: 'variable',
        },
        contentDetails: { isReusable: true },
      }),
    );
    if (!created?.id)
      throw new PlatformError('YouTube: API не создал поток вещания');
    return created;
  }

  private async createBroadcast(metadata: Metadata) {
    const created = await this.call<Broadcast>(
      'создание эфира',
      'liveBroadcasts',
      { part: 'snippet,status,contentDetails' },
      json('POST', {
        snippet: {
          title: metadata.title,
          description: metadata.description,
          scheduledStartTime: new Date().toISOString(),
        },
        status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
        contentDetails: { enableAutoStart: true, enableAutoStop: true },
      }),
    );
    if (!created?.id || !idPattern.test(created.id))
      throw new PlatformError('YouTube: API не создал эфир');
    const stream = await this.ensureStream(youtubeHorizontalStream);
    const bound = await this.call<Broadcast>(
      'привязка потока',
      'liveBroadcasts/bind',
      { part: parts, id: created.id, streamId: stream.id },
      { method: 'POST' },
    );
    if (!bound.contentDetails?.boundStreamId)
      throw new PlatformError('YouTube: эфир создан, но поток не привязан');
    this.saveConnection({ videoId: created.id });
    return bound;
  }

  async ensureVerticalStream() {
    const saved = this.oauth.credentials('youtube');
    if (saved.verticalKey) return;
    await this.refreshVerticalStream();
  }

  async refreshVerticalStream() {
    const stream = await this.ensureStream(youtubeVerticalStream);
    const ingest = await this.streamIngest(stream.id);
    this.saveConnection({
      verticalUrl: ingest.url,
      verticalKey: ingest.key,
    });
    return ingest;
  }

  async prepare(
    metadata: Metadata,
    cover?: Cover,
    automatic = false,
    create = false,
  ) {
    this.validateMetadata(metadata, cover);
    let broadcast: Broadcast;
    let streamId: string;
    try {
      ({ broadcast, streamId } = await this.preparedBroadcast(
        automatic || create,
      ));
    } catch (error) {
      if (
        !create ||
        !(error instanceof PlatformError) ||
        !(
          error.message.includes('подготовьте эфир') ||
          error.message.includes('незавершённый эфир')
        )
      )
        throw error;
      this.saveConnection({ videoId: undefined });
      broadcast = await this.createBroadcast(metadata);
      streamId = broadcast.contentDetails!.boundStreamId!;
    }
    const ingest =
      automatic || create ? await this.streamIngest(streamId) : undefined;
    if (create) await this.ensureVerticalStream();
    await this.writeMetadata(broadcast.id, metadata, cover);
    this.save(broadcast.id);
    return ingest;
  }

  async verify(): Promise<PlatformStatus> {
    const generation = this.generation;
    const saved = this.oauth.credentials('youtube');
    let broadcast = saved.preparedVideoId
      ? await this.get(saved.preparedVideoId)
      : await this.select();
    const url = watch(broadcast.id);
    const details = broadcast.contentDetails;
    if (generation !== this.generation) return { state: 'waiting', url };
    const monitor = details?.monitorStream?.enableMonitorStream === true;
    const canAdvance =
      details?.boundStreamId &&
      ['ready', 'testStarting', 'testing'].includes(lifecycle(broadcast) ?? '') &&
      (monitor ||
        (details.enableAutoStart === false &&
          process.env.YOUTUBE_API_TRANSITIONS === 'true' &&
          saved.preparedVideoId === broadcast.id));
    if (canAdvance && details.boundStreamId) {
      const horizontalActive = await this.streamActive(details.boundStreamId);
      const vertical = monitor
        ? await this.streamByTitle(youtubeVerticalStream)
        : undefined;
      const verticalActive = vertical?.id
        ? vertical.status?.streamStatus === 'active' ||
          (await this.streamActive(vertical.id))
        : true;
      if (generation !== this.generation) return { state: 'waiting', url };
      if (horizontalActive && !verticalActive)
        return {
          state: 'waiting',
          message: 'YouTube ждёт сигнал вертикального энкодера',
          url,
        };
      if (horizontalActive && verticalActive) {
        try {
          if (lifecycle(broadcast) === 'ready')
            broadcast = await this.transition(
              broadcast.id,
              monitor ? 'testing' : 'live',
            );
          if (monitor && lifecycle(broadcast) === 'testing')
            broadcast = await this.transition(broadcast.id, 'live');
        } catch (error) {
          const updated = await this.handleTransitionFailure(
            error,
            broadcast.id,
          );
          if (updated) broadcast = updated;
          else
            return {
              state: 'manual',
              message: 'Запустите эфир Dual Stream в YouTube Studio',
              url,
            };
        }
      }
    }
    if (
      generation === this.generation &&
      broadcast.snippet?.liveChatId &&
      !['complete', 'revoked'].includes(lifecycle(broadcast) ?? '')
    )
      this.watchChat(broadcast.snippet.liveChatId);
    if (lifecycle(broadcast) === 'live') {
      return {
        state: 'live',
        url,
        ...(details?.enableAutoStop !== true &&
          (details?.enableAutoStop !== false ||
            process.env.YOUTUBE_API_TRANSITIONS !== 'true' ||
            saved.preparedVideoId !== broadcast.id) && {
            message:
              'Автостоп выключен. По окончании завершите эфир в YouTube Studio.',
          }),
      };
    }
    if (
      lifecycle(broadcast) === 'complete' ||
      lifecycle(broadcast) === 'revoked'
    )
      return {
        state: 'manual',
        message: 'Этот эфир завершён. Подготовьте следующий в YouTube Studio.',
        url: studio,
      };
    if (
      details?.enableAutoStart !== true &&
      !monitor &&
      (process.env.YOUTUBE_API_TRANSITIONS !== 'true' ||
        saved.preparedVideoId !== broadcast.id ||
        !['ready', 'testing', 'liveStarting'].includes(
          lifecycle(broadcast) ?? '',
        ))
    )
      return {
        state: 'manual',
        message:
          'Автостарт выключен. Запустите эфир Dual Stream в YouTube Studio.',
        url,
      };
    return {
      state: 'waiting',
      message: monitor
        ? 'YouTube Studio держит эфир в подготовке: включён монитор потока, автостарт сам не выводит Dual Stream в эфир'
        : 'YouTube ещё не подтвердил эфир',
      url,
    };
  }

  async stop() {
    ++this.generation;
    this.chat.stop('youtube');
    const id = this.oauth.credentials('youtube').preparedVideoId;
    if (!id) return;
    if (process.env.YOUTUBE_API_TRANSITIONS !== 'true') {
      this.save(undefined);
      return;
    }
    const broadcast = await this.get(id);
    if (
      broadcast.contentDetails?.enableAutoStop === false &&
      ['testing', 'live', 'liveStarting'].includes(lifecycle(broadcast) ?? '')
    ) {
      try {
        await this.transition(id, 'complete');
      } catch (error) {
        const updated = await this.handleTransitionFailure(error, id);
        if (!updated || lifecycle(updated) !== 'complete')
          throw new PlatformError(
            'YouTube: завершите эфир в Studio и повторите завершение в панели',
          );
      }
    }
    this.save(undefined);
  }

  private transition(id: string, status: 'testing' | 'live' | 'complete') {
    // Transitions cannot configure or verify the second encoder; Studio owns it.
    return this.call<Broadcast>(
      'смена статуса эфира',
      'liveBroadcasts/transition',
      {
        part: parts,
        id,
        broadcastStatus: status,
      },
      { method: 'POST' },
    );
  }

  private async handleTransitionFailure(error: unknown, id: string) {
    if (
      error instanceof PlatformError &&
      (error.code === 'invalidTransition' ||
        error.code === 'redundantTransition' ||
        error.code === 'errorStreamInactive' ||
        error.status === 403)
    ) {
      const updated = await this.get(id);
      return ['testing', 'live', 'liveStarting', 'complete'].includes(
        lifecycle(updated) ?? '',
      )
        ? updated
        : undefined;
    }
    throw error;
  }

  private watchChat(id: string) {
    let pageToken: string | undefined;
    this.chat.start('youtube', id, async (signal, healthy) => {
      while (!signal.aborted) {
        let page: ChatPage;
        try {
          page = await this.call(
            'чтение чата',
            'liveChat/messages',
            {
              part: 'id,snippet,authorDetails',
              liveChatId: id,
              maxResults: '200',
              ...(pageToken && { pageToken }),
            },
            { signal },
          );
        } catch (error) {
          if (error instanceof PlatformError) {
            if (
              [
                'liveChatEnded',
                'liveChatDisabled',
                'liveChatNotFound',
              ].includes(error.code ?? '')
            ) {
              await pause(60_000, signal);
              continue;
            }
            if (error.status === 400) pageToken = undefined;
            if (error.code === 'quotaExceeded') await pause(300_000, signal);
          }
          throw error;
        }
        if (signal.aborted) return;
        healthy();
        for (const item of page.items ?? []) {
          const { snippet, authorDetails } = item;
          if (
            ![
              'textMessageEvent',
              'superChatEvent',
              'superStickerEvent',
            ].includes(snippet?.type ?? '')
          )
            continue;
          if (authorDetails?.displayName && snippet?.displayMessage) {
            this.chat.push({
              id: item.id,
              platform: 'youtube',
              author: authorDetails.displayName,
              text: snippet.displayMessage,
              timestamp: timestamp(snippet.publishedAt),
            });
          }
        }
        pageToken = page.nextPageToken;
        await pause(
          page.offlineAt
            ? 60_000
            : Math.max(1000, page.pollingIntervalMillis ?? 5000),
          signal,
        );
      }
    });
  }
}
