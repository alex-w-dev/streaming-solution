import { StreamingService } from './streaming.service';

jest.mock('./storage', () => {
  const files = new Map<string, unknown>();
  const config = {
    apiUrl: 'http://10.77.42.1:8080',
    username: 'test',
    password: 'test',
    internalRtmp: 'rtmp://10.77.42.1:1935/live',
    ingestRtmp: 'rtmp://10.77.42.1:1935/live',
  };
  return {
    Storage: class {
      reset() {
        files.clear();
      }
      read(name: string, fallback: unknown) {
        return name === 'relay.json'
          ? {
              first: config,
              singapore: {
                ...config,
                ingestRtmp: 'rtmp://10.77.42.2:1935/live',
              },
            }
          : structuredClone(files.get(name) ?? fallback);
      }
      write(name: string, data: unknown) {
        files.set(name, structuredClone(data));
      }
    },
  };
});

jest.mock('./obs', () => ({
  localObsConfig: () => ({}),
  Obs: class {
    status = jest
      .fn()
      .mockResolvedValue({ horizontal: false, vertical: false });
    set = jest.fn().mockResolvedValue(undefined);
  },
}));

jest.mock('./relay', () => {
  const actual = jest.requireActual<typeof import('./relay')>('./relay');
  return {
    ...actual,
    Relay: class {
      constructor(
        private readonly name: string,
        private readonly config: { ingestRtmp: string },
      ) {}
      check = jest.fn().mockResolvedValue(undefined);
      sending = jest.fn().mockResolvedValue(true);
      start = jest.fn().mockResolvedValue(undefined);
      stop = jest.fn().mockResolvedValue(undefined);
      ingest(format: string) {
        return `${this.config.ingestRtmp}/${format}.stream`;
      }
    },
  };
});

jest.mock('./platforms', () => ({
  Platforms: class {
    callback = jest.fn().mockResolvedValue(undefined);
    ingest = jest.fn();
    prepare = jest.fn().mockResolvedValue(undefined);
    stop = jest.fn().mockResolvedValue(undefined);
    endYoutubeBroadcasts = jest.fn();
    verify = jest.fn().mockResolvedValue({ state: 'sending' });
    existing = jest.fn().mockImplementation(async (platform: string) =>
      platform === 'youtube'
        ? { exists: false, needsCreate: true, canStart: false, message: 'На YouTube ещё нет подготовленного эфира' }
        : { exists: false, needsCreate: false, canStart: true },
    );
    oauthAvailable = jest.fn().mockReturnValue(false);
    youtubeVideoId = jest.fn().mockReturnValue('exampleYT11');
    youtubeChannel = jest
      .fn()
      .mockResolvedValue({ id: 'channel', title: 'Channel' });
  },
}));

jest.mock('./youtube-studio', () => ({
  YoutubeStudio: class {
    login = jest.fn().mockResolvedValue(undefined);
    configure = jest.fn().mockResolvedValue(undefined);
    ready = jest.fn().mockResolvedValue(false);
  },
}));

const draft = { title: 'Тест', tags: [], destinations: ['youtube', 'twitch'] };
type FakeRelay = {
  check: jest.Mock;
  start: jest.Mock<Promise<void>, [id: string, format: string, url: string]>;
  stop: jest.Mock;
};
function fakePlatforms(service: StreamingService) {
  return service.platforms as unknown as {
    callback: jest.Mock;
    ingest: jest.Mock;
    prepare: jest.Mock;
    existing: jest.Mock;
    endYoutubeBroadcasts: jest.Mock;
  };
}
function dependencies(service: StreamingService) {
  return service as unknown as {
    obs: { set: jest.Mock };
    relays: { first: FakeRelay; singapore: FakeRelay };
  };
}
function configure(service: StreamingService) {
  service.configure({
    platform: 'youtube',
    key: 'main',
    verticalKey: 'vertical',
  });
  service.configure({ platform: 'twitch', key: 'horizontal' });
}

describe('StreamingService', () => {
  beforeEach(() => {
    const storage = new StreamingService().storage as unknown as {
      reset(): void;
    };
    storage.reset();
  });

  it('imports on login, uses the imported credentials, and keeps secrets off the connections API', async () => {
    const service = new StreamingService();
    const { relays } = dependencies(service);
    const platforms = fakePlatforms(service);
    platforms.ingest.mockResolvedValue({
      key: 'secret-key',
      url: 'rtmps://twitch.test/app',
    });
    expect(await service.oauthCallback('twitch', 'code', 'state')).toBe(true);
    expect(platforms.callback).toHaveBeenCalledWith('twitch', 'code', 'state');
    expect(service.connections().destinations.twitch).toMatchObject({
      configured: true,
      imported: true,
      saved: { url: true, key: true },
    });
    expect(JSON.stringify(service.connections())).not.toMatch(
      /secret-key|twitch\.test|accessToken|refreshToken/,
    );
    expect(service.connectionValues('twitch')).toEqual({
      url: 'rtmps://twitch.test/app',
      key: 'secret-key',
    });
    await service.prepare({ ...draft, destinations: ['twitch'] });
    await service.start({ ...draft, destinations: ['twitch'] });
    expect(relays.first.start).toHaveBeenCalledWith(
      expect.any(String),
      'horizontal',
      'rtmps://twitch.test/app/secret-key',
    );
    await service.stop();

    service.configure({ platform: 'twitch', key: 'manual-key' });
    expect(service.connections().destinations.twitch.imported).toBe(false);
    platforms.ingest.mockRejectedValue(new Error('provider failed'));
    expect(await service.oauthCallback('twitch', 'code', 'state')).toBe(false);
    expect(service.connections().destinations.twitch.configured).toBe(true);
    await expect(service.syncConnection('unknown')).rejects.toThrow('ручной');
  });

  it('ends old YouTube broadcasts and forgets a deleted broadcast id', async () => {
    const service = new StreamingService();
    const platforms = fakePlatforms(service);
    service.configure({ platform: 'youtube', videoId: 'exampleYT11' });
    platforms.endYoutubeBroadcasts.mockResolvedValue({
      completed: 0,
      deleted: 1,
      remaining: 0,
      endedIds: ['exampleYT11'],
    });
    await expect(service.endYoutubeBroadcasts()).resolves.toEqual({
      completed: 0,
      deleted: 1,
      remaining: 0,
    });
    expect(
      service.storage.read<{ youtube?: { videoId?: string } }>(
        'connections.json',
        {},
      ).youtube?.videoId,
    ).toBeUndefined();
  });

  it('refreshes YouTube’s main destination at start and leaves the vertical destination manual', async () => {
    const service = new StreamingService();
    const { relays } = dependencies(service);
    const platforms = fakePlatforms(service);
    platforms.ingest.mockResolvedValue({
      key: 'previous-key',
      url: 'rtmps://youtube.test/previous',
    });
    await service.syncConnection('youtube');
    service.configure({ platform: 'youtube', verticalKey: 'vertical' });
    expect(service.connections().destinations.youtube.configured).toBe(true);
    platforms.prepare.mockResolvedValue({
      key: 'current-key',
      url: 'rtmps://youtube.test/current',
    });
    await expect(
      service.start({ ...draft, destinations: ['youtube'] }),
    ).rejects.toThrow('На YouTube ещё нет подготовленного эфира');
    await service.prepare({ ...draft, destinations: ['youtube'] });
    service.markYoutubeVerticalReady();
    await service.start({ ...draft, destinations: ['youtube'] });
    expect(platforms.prepare).toHaveBeenCalledWith(
      'youtube',
      expect.any(Object),
      undefined,
      true,
      true,
    );
    expect(
      relays.singapore.start.mock.calls.map((call) => call.slice(1)),
    ).toEqual([
      ['horizontal', 'rtmps://youtube.test/current/current-key'],
      ['vertical', 'rtmps://a.rtmps.youtube.com/live2/vertical'],
    ]);
    await service.stop();
  });

  it('creates both YouTube routes through Singapore and keeps repeated start idempotent', async () => {
    const service = new StreamingService();
    const { relays, obs } = dependencies(service);
    configure(service);
    await service.prepare(draft);
    service.markYoutubeVerticalReady();
    expect(await service.start(draft)).toMatchObject({ phase: 'live' });
    expect(relays.first.start.mock.calls.map((call) => call.slice(1))).toEqual(
      expect.arrayContaining([
        ['horizontal', 'rtmp://10.77.42.2:1935/live/horizontal.stream'],
        ['vertical', 'rtmp://10.77.42.2:1935/live/vertical.stream'],
        ['horizontal', 'rtmp://live.twitch.tv/app/horizontal'],
      ]),
    );
    expect(relays.singapore.start).toHaveBeenCalledTimes(2);
    expect(obs.set.mock.calls).toEqual([
      ['horizontal', true],
      ['vertical', true],
    ]);

    await service.start(draft);
    expect(obs.set).toHaveBeenCalledTimes(2);
    expect((await service.stop()).phase).toBe('idle');
    expect(relays.first.stop).toHaveBeenCalledTimes(3);
    expect(relays.singapore.stop).toHaveBeenCalledTimes(2);
  });

  it('starts the horizontal platforms when Singapore is down', async () => {
    const service = new StreamingService();
    const { relays, obs } = dependencies(service);
    configure(service);
    await service.prepare(draft);
    service.markYoutubeVerticalReady();
    relays.singapore.check.mockRejectedValueOnce(
      new Error('Сингапур недоступен'),
    );
    expect(await service.start(draft)).toMatchObject({
      phase: 'live',
      destinations: { youtube: { state: 'error' } },
    });
    expect(obs.set.mock.calls).toEqual([['horizontal', true]]);
    expect(relays.first.start).toHaveBeenCalledTimes(1);
    expect((await service.stop()).phase).toBe('idle');
  });

  it('blocks YouTube start until Dual Stream vertical Encoder is confirmed', async () => {
    const service = new StreamingService();
    const platforms = fakePlatforms(service);
    configure(service);
    (
      service as unknown as {
        saveAccount(platform: string, patch: { accessToken: string }): void;
      }
    ).saveAccount('youtube', { accessToken: 'test-token' });
    platforms.existing.mockImplementation(async (platform: string) =>
      platform === 'youtube'
        ? {
            exists: true,
            needsCreate: false,
            canStart: true,
            videoId: 'exampleYT11',
            message: 'На YouTube уже есть подготовленный эфир',
          }
        : { exists: false, needsCreate: false, canStart: true },
    );
    expect(await service.status()).toMatchObject({
      readiness: {
        youtube: {
          exists: true,
          canStart: false,
          message:
            'Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream',
        },
      },
    });
    await expect(
      service.start({ ...draft, destinations: ['youtube'], platform: 'youtube' }),
    ).rejects.toThrow(
      'Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream',
    );

    const studio = (
      service as unknown as {
        studio: { configure: jest.Mock; ready: jest.Mock; login: jest.Mock };
      }
    ).studio;
    await service.prepare({ ...draft, destinations: ['youtube'] });
    expect(studio.configure).not.toHaveBeenCalled();
    expect(studio.ready).not.toHaveBeenCalled();
    expect(studio.login).not.toHaveBeenCalled();
    expect(await service.status()).toMatchObject({
      prepared: { youtubeStudio: false },
      readiness: {
        youtube: {
          canStart: false,
          message:
            'Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream',
        },
      },
    });
    await expect(
      service.start({ ...draft, destinations: ['youtube'], platform: 'youtube' }),
    ).rejects.toThrow(
      'Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream',
    );

    service.markYoutubeVerticalReady();
    expect(await service.status()).toMatchObject({
      prepared: { youtubeStudio: true },
      readiness: { youtube: { canStart: true } },
    });
    await expect(
      service.start({ ...draft, destinations: ['youtube'], platform: 'youtube' }),
    ).resolves.toMatchObject({ phase: 'live' });
    await service.stop();
  });

  it('clears a leftover YouTube API timeout after a later inspect succeeds', async () => {
    const service = new StreamingService();
    const platforms = fakePlatforms(service);
    configure(service);
    (
      service as unknown as {
        saveAccount(platform: string, patch: { accessToken: string }): void;
      }
    ).saveAccount('youtube', { accessToken: 'test-token' });
    platforms.prepare.mockRejectedValueOnce(
      new Error('YouTube: проверка эфира — нет ответа от API'),
    );
    await service.prepare({ ...draft, destinations: ['youtube'] });
    const status = await service.status();
    expect(status.prepared).toBeNull();
    expect(status.readiness.youtube.message).toBe(
      'На YouTube ещё нет подготовленного эфира',
    );
  });

  it('retries unfinished teardown after restarting the backend', async () => {
    const service = new StreamingService();
    configure(service);
    await service.prepare(draft);
    service.markYoutubeVerticalReady();
    await service.start(draft);
    dependencies(service).relays.singapore.stop.mockRejectedValueOnce(
      new Error('Lost link'),
    );
    expect((await service.stop()).phase).toBe('error');
    const restarted = new StreamingService();
    expect((await restarted.stop()).phase).toBe('idle');
    expect(dependencies(restarted).relays.singapore.stop).toHaveBeenCalled();
  });
});
