import { Platforms, type PlatformConnection } from './platforms';
import { ChatRing } from './platforms/chat';

class TestSocket extends EventTarget {
  closed = false;
  sent: string[] = [];

  constructor(readonly url: string) {
    super();
  }

  send(message: string) {
    this.sent.push(message);
  }

  close() {
    this.closed = true;
    this.dispatchEvent(new Event('close'));
  }

  frame(data: object) {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(data) }),
    );
  }
}

const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });
const requestUrl = (input: Parameters<typeof fetch>[0]) =>
  new URL(input instanceof Request ? input.url : input);
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const metadata = {
  title: 'Title',
  description: 'Description',
  tags: ['tag'],
  category: '',
};
const youtubeId = 'exampleYT11';
const env = process.env;

describe('streaming platforms', () => {
  let saved: Record<string, PlatformConnection>;
  let platforms: Platforms;
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let sockets: TestSocket[];

  beforeEach(() => {
    process.env = {
      ...env,
      STREAMING_ORIGIN: 'http://localhost:5173',
      YOUTUBE_CLIENT_ID: 'youtube-id',
      YOUTUBE_CLIENT_SECRET: 'youtube-secret',
      YOUTUBE_API_TRANSITIONS: 'false',
      TWITCH_CLIENT_ID: 'twitch-id',
      TWITCH_CLIENT_SECRET: 'twitch-secret',
      VK_CLIENT_ID: 'vk-id',
      VK_CLIENT_SECRET: 'vk-secret',
    };
    saved = {};
    platforms = new Platforms({
      load: () => saved,
      save: (platform, patch) => {
        saved[platform] = { ...saved[platform], ...patch };
      },
    });
    fetchMock = jest.spyOn(globalThis, 'fetch');
    sockets = [];
    jest.spyOn(globalThis, 'WebSocket').mockImplementation((url) => {
      const ws = new TestSocket(String(url));
      sockets.push(ws);
      return ws as unknown as WebSocket;
    });
  });

  afterEach(() => {
    platforms.close();
    jest.restoreAllMocks();
    process.env = env;
  });

  it('uses platform-bound single-use OAuth state and a PKCE verifier for Google', async () => {
    saved.youtube = {
      ingest: { key: 'old-account-key', url: 'rtmps://youtube.test/live2' },
      verticalKey: 'manual-vertical',
    };
    const url = new URL(platforms.authorize('youtube'));
    const state = url.searchParams.get('state')!;
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:5173/api/streaming/oauth/youtube/callback',
    );
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    await expect(platforms.callback('twitch', 'code', state)).rejects.toThrow(
      'недействителен',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(
      response({
        access_token: 'access',
        refresh_token: 'refresh',
        expires_in: 3600,
      }),
    );
    await platforms.callback('youtube', 'code', state);
    await expect(platforms.callback('youtube', 'code', state)).rejects.toThrow(
      'недействителен',
    );
    const body = fetchMock.mock.calls[0][1]?.body as URLSearchParams;
    expect(body.get('code_verifier')).toBeTruthy();
    expect(saved.youtube).toMatchObject({
      accessToken: 'access',
      refreshToken: 'refresh',
      ingest: undefined,
      verticalKey: 'manual-vertical',
    });
  });

  it('refreshes VK once for concurrent callers, rotates the token and redacts provider errors', async () => {
    saved.vk = {
      accessToken: 'stale',
      refreshToken: 'old-refresh',
      expiresAt: 0,
    };
    let tokens = 0;
    fetchMock.mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url.pathname === '/oauth/server/token') {
        tokens++;
        expect(new Headers(init?.headers).get('authorization')).toBe(
          `Basic ${Buffer.from('vk-id:vk-secret').toString('base64')}`,
        );
        expect((init?.body as URLSearchParams).get('redirect_uri')).toBe(
          'http://localhost:5173/api/streaming/oauth/vk/callback',
        );
        return Promise.resolve(
          response({
            access_token: 'new',
            refresh_token: 'new-refresh',
            expires_in: 3600,
          }),
        );
      }
      if (url.pathname === '/v1/current_user')
        return Promise.resolve(
          response({ data: { channel: { url: 'streamer' } } }),
        );
      return Promise.resolve(
        response(
          { error_description: 'secret https://provider.example/token' },
          403,
        ),
      );
    });
    const results = await Promise.allSettled([
      platforms.verify('vk'),
      platforms.prepare('vk', metadata),
    ]);
    expect(tokens).toBe(1);
    expect(saved.vk).toMatchObject({
      accessToken: 'new',
      refreshToken: 'new-refresh',
    });
    for (const result of results) {
      expect(result.status).toBe('rejected');
      if (result.status !== 'rejected') continue;
      const error: unknown = result.reason;
      expect(error).toBeInstanceOf(Error);
      if (error instanceof Error) {
        expect(error.message).toMatch('недостаточно прав');
        expect(error.message).not.toContain('secret');
      }
    }
  });

  it('retries a platform API call after a network timeout', async () => {
    saved.youtube = { accessToken: 'access' };
    fetchMock
      .mockRejectedValueOnce(new Error('timeout'))
      .mockImplementation(async () => response({ items: [] }));
    await expect(platforms.existing('youtube')).resolves.toMatchObject({
      exists: false,
      needsCreate: true,
    });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  it('clears revoked OAuth credentials without dropping encoder configuration', async () => {
    saved.vk = {
      accessToken: 'stale',
      refreshToken: 'refresh',
      key: 'rtmp',
      expiresAt: 0,
    };
    fetchMock.mockResolvedValueOnce(response({ error: 'invalid_grant' }, 400));
    await expect(platforms.verify('vk')).rejects.toThrow(
      'подключите аккаунт заново',
    );
    expect(saved.vk).toMatchObject({
      accessToken: undefined,
      refreshToken: undefined,
      key: 'rtmp',
    });
  });

  it('reads the authenticated Twitch channel key only with the new scope', async () => {
    expect(
      new URL(platforms.authorize('twitch')).searchParams.get('scope'),
    ).toContain('channel:read:stream_key');
    saved.twitch = { accessToken: 'old-grant' };
    const identity = {
      client_id: 'twitch-id',
      login: 'streamer',
      user_id: '120',
      scopes: ['channel:manage:broadcast', 'user:read:chat'],
    };
    fetchMock.mockResolvedValueOnce(response(identity));
    await expect(platforms.ingest('twitch')).rejects.toThrow('войдите заново');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    saved.twitch.accessToken = 'new-grant';
    fetchMock
      .mockResolvedValueOnce(
        response({
          ...identity,
          scopes: [...identity.scopes, 'channel:read:stream_key'],
        }),
      )
      .mockResolvedValueOnce(
        response({ data: [{ stream_key: 'twitch-key' }] }),
      );
    await expect(platforms.ingest('twitch')).resolves.toEqual({
      key: 'twitch-key',
      url: 'rtmps://ingest.global-contribute.live-video.net/app',
    });
    const [url, init] = fetchMock.mock.calls[2];
    expect(requestUrl(url).href).toBe(
      'https://api.twitch.tv/helix/streams/key?broadcaster_id=120',
    );
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer new-grant',
    );
  });

  it('gets VK encoder credentials for the logged-in owner', async () => {
    expect(
      new URL(platforms.authorize('vk')).searchParams.get('scope'),
    ).toContain('channel:credentials');
    saved.vk = { accessToken: 'vk-owner' };
    fetchMock
      .mockResolvedValueOnce(response({ data: { channel: { url: 'owner' } } }))
      .mockResolvedValueOnce(
        response({ data: { url: 'rtmps://vk.test/live', token: 'vk-key' } }),
      );
    await expect(platforms.ingest('vk')).resolves.toEqual({
      url: 'rtmps://vk.test/live',
      key: 'vk-key',
    });
    expect(requestUrl(fetchMock.mock.calls[1][0]).href).toBe(
      'https://apidev.live.vkvideo.ru/v1/channel/credentials?channel_url=owner',
    );
  });

  it('takes YouTube RTMPS only from the broadcast’s bound stream and rejects ambiguity', async () => {
    saved.youtube = {
      accessToken: 'access',
      key: 'old-manual',
      verticalKey: 'vertical',
    };
    const broadcast = {
      id: youtubeId,
      contentDetails: { boundStreamId: 'encoder' },
      status: { lifeCycleStatus: 'ready' },
    };
    fetchMock.mockResolvedValueOnce(
      response({
        items: [broadcast, { ...broadcast, id: 'anotherYT11' }],
      }),
    );
    await expect(platforms.ingest('youtube')).rejects.toThrow('несколько');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      requestUrl(fetchMock.mock.calls[0][0]).searchParams.get(
        'broadcastStatus',
      ),
    ).toBe('upcoming');
    saved.youtube.videoId = youtubeId;
    fetchMock
      .mockResolvedValueOnce(response({ items: [broadcast] }))
      .mockResolvedValueOnce(
        response({
          items: [
            {
              id: 'encoder',
              cdn: {
                ingestionType: 'rtmp',
                ingestionInfo: {
                  streamName: 'main',
                  ingestionAddress: 'rtmp://youtube.test/live2',
                  rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                  backupIngestionAddress: 'rtmp://backup.test/live2',
                },
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        response({
          items: [
            {
              id: 'vertical-stream',
              snippet: { title: 'Streaming panel vertical' },
              cdn: {
                ingestionType: 'rtmp',
                ingestionInfo: {
                  streamName: 'vertical-refreshed',
                  rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                },
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        response({
          items: [
            {
              id: 'vertical-stream',
              cdn: {
                ingestionType: 'rtmp',
                ingestionInfo: {
                  streamName: 'vertical-refreshed',
                  rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                },
              },
            },
          ],
        }),
      );
    await expect(platforms.ingest('youtube')).resolves.toEqual({
      url: 'rtmps://youtube.test/live2',
      key: 'main',
    });
    expect(requestUrl(fetchMock.mock.calls[2][0]).searchParams.get('id')).toBe(
      'encoder',
    );
    expect(saved.youtube.verticalKey).toBe('vertical-refreshed');
    expect(saved.youtube.videoId).toBe(youtubeId);
  });

  it('creates panel YouTube streams when no broadcast is prepared yet', async () => {
    saved.youtube = { accessToken: 'access' };
    fetchMock.mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/liveBroadcasts'))
        return Promise.resolve(response({ items: [] }));
      if (url.pathname.endsWith('/liveStreams') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          snippet?: { title?: string };
        };
        return Promise.resolve(
          response({
            id:
              body.snippet?.title === 'Streaming panel vertical'
                ? 'vertical-stream'
                : 'horizontal-stream',
            cdn: {
              ingestionType: 'rtmp',
              ingestionInfo: {
                rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                streamName:
                  body.snippet?.title === 'Streaming panel vertical'
                    ? 'vertical-key'
                    : 'horizontal-key',
              },
            },
          }),
        );
      }
      if (url.pathname.endsWith('/liveStreams')) {
        const id = url.searchParams.get('id');
        if (id)
          return Promise.resolve(
            response({
              items: [
                {
                  id,
                  cdn: {
                    ingestionType: 'rtmp',
                    ingestionInfo: {
                      rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                      streamName:
                        id === 'vertical-stream'
                          ? 'vertical-key'
                          : 'horizontal-key',
                    },
                  },
                },
              ],
            }),
          );
        return Promise.resolve(response({ items: [] }));
      }
      return Promise.resolve(response({ items: [] }));
    });
    await expect(platforms.ingest('youtube')).resolves.toEqual({
      url: 'rtmps://youtube.test/live2',
      key: 'horizontal-key',
    });
    expect(saved.youtube.verticalKey).toBe('vertical-key');
    expect(saved.youtube.videoId).toBeUndefined();
  });

  it('creates a new YouTube broadcast when the saved one is already finished', async () => {
    saved.youtube = { accessToken: 'access', videoId: 'completeYT1' };
    fetchMock.mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/liveBroadcasts') && url.searchParams.get('id') === 'completeYT1')
        return Promise.resolve(
          response({
            items: [
              {
                id: 'completeYT1',
                contentDetails: { boundStreamId: 'old-stream' },
                status: { lifeCycleStatus: 'complete' },
              },
            ],
          }),
        );
      if (url.pathname.endsWith('/liveBroadcasts') && init?.method === 'POST')
        return Promise.resolve(response({ id: youtubeId }));
      if (url.pathname.endsWith('/bind'))
        return Promise.resolve(
          response({
            id: youtubeId,
            contentDetails: { boundStreamId: 'horizontal-stream' },
            status: { lifeCycleStatus: 'ready' },
          }),
        );
      if (url.pathname.endsWith('/liveStreams') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          snippet?: { title?: string };
        };
        return Promise.resolve(
          response({
            id:
              body.snippet?.title === 'Streaming panel vertical'
                ? 'vertical-stream'
                : 'horizontal-stream',
            cdn: {
              ingestionType: 'rtmp',
              ingestionInfo: {
                rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                streamName:
                  body.snippet?.title === 'Streaming panel vertical'
                    ? 'vertical-key'
                    : 'horizontal-key',
              },
            },
          }),
        );
      }
      if (url.pathname.endsWith('/liveStreams')) {
        const id = url.searchParams.get('id');
        if (id)
          return Promise.resolve(
            response({
              items: [
                {
                  id,
                  cdn: {
                    ingestionType: 'rtmp',
                    ingestionInfo: {
                      rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                      streamName:
                        id === 'vertical-stream'
                          ? 'vertical-key'
                          : 'horizontal-key',
                    },
                  },
                },
              ],
            }),
          );
        return Promise.resolve(response({ items: [] }));
      }
      if (url.pathname.endsWith('/videos') && init?.method === 'PUT')
        return Promise.resolve(response({}));
      if (url.pathname.endsWith('/videos'))
        return Promise.resolve(
          response({
            items: [{ id: youtubeId, snippet: { categoryId: '20' } }],
          }),
        );
      return Promise.resolve(response({ items: [] }));
    });
    await expect(
      platforms.prepare('youtube', metadata, undefined, true, true),
    ).resolves.toMatchObject({ key: 'horizontal-key' });
    expect(saved.youtube.videoId).toBe(youtubeId);
    expect(saved.youtube.preparedVideoId).toBe(youtubeId);
  });

  it('binds a prepared YouTube broadcast that lost its encoder', async () => {
    saved.youtube = { accessToken: 'access', videoId: youtubeId };
    fetchMock.mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/liveBroadcasts') && url.searchParams.get('id') === youtubeId)
        return Promise.resolve(
          response({
            items: [
              {
                id: youtubeId,
                contentDetails: {},
                status: { lifeCycleStatus: 'ready' },
              },
            ],
          }),
        );
      if (url.pathname.endsWith('/bind'))
        return Promise.resolve(
          response({
            id: youtubeId,
            contentDetails: { boundStreamId: 'horizontal-stream' },
            status: { lifeCycleStatus: 'ready' },
          }),
        );
      if (url.pathname.endsWith('/liveStreams') && init?.method === 'POST')
        return Promise.resolve(
          response({
            id: 'horizontal-stream',
            cdn: {
              ingestionType: 'rtmp',
              ingestionInfo: {
                rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                streamName: 'horizontal-key',
              },
            },
          }),
        );
      if (url.pathname.endsWith('/liveStreams'))
        return Promise.resolve(
          response({
            items: [
              {
                id: url.searchParams.get('id') || 'horizontal-stream',
                snippet: { title: 'Streaming panel horizontal' },
                cdn: {
                  ingestionType: 'rtmp',
                  ingestionInfo: {
                    rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                    streamName: url.searchParams.get('id') === 'vertical-stream'
                      ? 'vertical-key'
                      : 'horizontal-key',
                  },
                },
              },
            ],
          }),
        );
      if (url.pathname.endsWith('/videos') && init?.method === 'PUT')
        return Promise.resolve(response({}));
      if (url.pathname.endsWith('/videos'))
        return Promise.resolve(
          response({
            items: [{ id: youtubeId, snippet: { categoryId: '20' } }],
          }),
        );
      return Promise.resolve(response({ items: [] }));
    });
    await expect(
      platforms.prepare('youtube', metadata, undefined, true, true),
    ).resolves.toMatchObject({ key: 'horizontal-key' });
    expect(
      fetchMock.mock.calls.some(([url]) =>
        requestUrl(url).pathname.endsWith('/bind'),
      ),
    ).toBe(true);
  });

  it('creates a YouTube broadcast and a vertical stream when none is prepared', async () => {
    saved.youtube = { accessToken: 'access' };
    const calls: string[] = [];
    fetchMock.mockImplementation((input, init) => {
      const url = requestUrl(input);
      calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
      if (url.pathname.endsWith('/liveBroadcasts') && init?.method === 'POST')
        return Promise.resolve(response({ id: youtubeId }));
      if (url.pathname.endsWith('/bind'))
        return Promise.resolve(
          response({
            id: youtubeId,
            contentDetails: { boundStreamId: 'horizontal-stream' },
            status: { lifeCycleStatus: 'ready' },
          }),
        );
      if (url.pathname.endsWith('/liveStreams') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          snippet?: { title?: string };
        };
        return Promise.resolve(
          response({
            id:
              body.snippet?.title === 'Streaming panel vertical'
                ? 'vertical-stream'
                : 'horizontal-stream',
            cdn: {
              ingestionType: 'rtmp',
              ingestionInfo: {
                rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                streamName:
                  body.snippet?.title === 'Streaming panel vertical'
                    ? 'vertical-key'
                    : 'horizontal-key',
              },
            },
          }),
        );
      }
      if (url.pathname.endsWith('/liveStreams')) {
        const id = url.searchParams.get('id');
        if (id)
          return Promise.resolve(
            response({
              items: [
                {
                  id,
                  cdn: {
                    ingestionType: 'rtmp',
                    ingestionInfo: {
                      rtmpsIngestionAddress: 'rtmps://youtube.test/live2',
                      streamName:
                        id === 'vertical-stream'
                          ? 'vertical-key'
                          : 'horizontal-key',
                    },
                  },
                },
              ],
            }),
          );
        return Promise.resolve(response({ items: [] }));
      }
      if (url.pathname.endsWith('/videos') && init?.method === 'PUT')
        return Promise.resolve(response({}));
      if (url.pathname.endsWith('/videos'))
        return Promise.resolve(
          response({
            items: [{ id: youtubeId, snippet: { categoryId: '20' } }],
          }),
        );
      return Promise.resolve(response({ items: [] }));
    });
    await expect(
      platforms.prepare('youtube', metadata, undefined, true, true),
    ).resolves.toEqual({
      url: 'rtmps://youtube.test/live2',
      key: 'horizontal-key',
    });
    expect(saved.youtube).toMatchObject({
      videoId: youtubeId,
      preparedVideoId: youtubeId,
      verticalKey: 'vertical-key',
    });
    expect(calls.some((call) => call.includes('/bind'))).toBe(true);
  });

  it('selects a matching prepared YouTube encoder broadcast and keeps Studio controls by default', async () => {
    saved.youtube = {
      accessToken: 'access',
      key: 'first',
      verticalKey: 'second',
    };
    const broadcast = {
      id: youtubeId,
      contentDetails: {
        boundStreamId: 'encoder',
        enableAutoStart: false,
        enableAutoStop: false,
      },
      status: { lifeCycleStatus: 'ready' },
    };
    fetchMock.mockImplementation((input) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/liveBroadcasts'))
        return Promise.resolve(
          response({
            items:
              url.searchParams.get('broadcastStatus') === 'active'
                ? []
                : [broadcast],
          }),
        );
      if (url.pathname.endsWith('/liveStreams'))
        return Promise.resolve(
          response({
            items: [
              {
                id: 'encoder',
                cdn: { ingestionInfo: { streamName: 'first' } },
              },
            ],
          }),
        );
      if (url.pathname.endsWith('/videos'))
        return Promise.resolve(
          response({
            items: [{ id: youtubeId, snippet: { categoryId: '20' } }],
          }),
        );
      if (url.pathname.endsWith('/thumbnails/set'))
        return Promise.resolve(response({}));
      throw new Error('unexpected URL');
    });
    await platforms.prepare('youtube', metadata, {
      type: 'image/png',
      body: Buffer.from([1, 2]),
    });
    expect(saved.youtube.preparedVideoId).toBe(youtubeId);
    const update = fetchMock.mock.calls.find(
      ([, init]) => init?.method === 'PUT',
    );
    const body = update?.[1]?.body;
    expect(typeof body).toBe('string');
    expect(JSON.parse(typeof body === 'string' ? body : '{}')).toEqual({
      id: youtubeId,
      snippet: {
        categoryId: '20',
        title: 'Title',
        description: 'Description',
        tags: ['tag'],
      },
    });
    expect(await platforms.verify('youtube')).toMatchObject({
      state: 'manual',
      url: `https://www.youtube.com/watch?v=${youtubeId}`,
    });
    await platforms.stop('youtube');
    expect(saved.youtube.preparedVideoId).toBeUndefined();
    expect(
      fetchMock.mock.calls.some(([url]) =>
        requestUrl(url).pathname.endsWith('/transition'),
      ),
    ).toBe(false);
  });

  it('completes live YouTube broadcasts and deletes the unstarted ones', async () => {
    saved.youtube = { accessToken: 'access', videoId: youtubeId };
    const liveId = 'liveBroad01';
    const readyId = 'readyBroad1';
    const actions: string[] = [];
    fetchMock.mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/transition')) {
        actions.push(`complete:${url.searchParams.get('id')}`);
        return Promise.resolve(
          response({
            id: liveId,
            status: { lifeCycleStatus: 'complete' },
          }),
        );
      }
      if (init?.method === 'DELETE') {
        actions.push(`delete:${url.searchParams.get('id')}`);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      const status = url.searchParams.get('broadcastStatus');
      const items =
        actions.length > 0
          ? []
          : status === 'active'
            ? [{ id: liveId, status: { lifeCycleStatus: 'live' } }]
            : [{ id: readyId, status: { lifeCycleStatus: 'ready' } }];
      return Promise.resolve(response({ items }));
    });
    await expect(platforms.endYoutubeBroadcasts()).resolves.toEqual({
      completed: 1,
      deleted: 1,
      remaining: 0,
      endedIds: [liveId, readyId],
    });
    expect(actions).toEqual([`complete:${liveId}`, `delete:${readyId}`]);
  });

  it('only transitions the pinned YouTube broadcast after checking the signal', async () => {
    process.env.YOUTUBE_API_TRANSITIONS = 'true';
    saved.youtube = { accessToken: 'access', preparedVideoId: youtubeId };
    let streamStatus = 'ready';
    let active = false;
    const changes: string[] = [];
    fetchMock.mockImplementation((input) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/liveStreams'))
        return Promise.resolve(
          response({
            items: [
              {
                id: 'encoder',
                status: { streamStatus: active ? 'active' : 'ready' },
              },
            ],
          }),
        );
      const broadcast = () => ({
        id: youtubeId,
        contentDetails: {
          boundStreamId: 'encoder',
          enableAutoStart: false,
          enableAutoStop: false,
        },
        status: { lifeCycleStatus: streamStatus },
      });
      if (url.pathname.endsWith('/transition')) {
        expect(url.searchParams.get('id')).toBe(youtubeId);
        streamStatus = url.searchParams.get('broadcastStatus')!;
        changes.push(streamStatus);
        return Promise.resolve(response(broadcast()));
      }
      return Promise.resolve(response({ items: [broadcast()] }));
    });
    expect(await platforms.verify('youtube')).toMatchObject({
      state: 'waiting',
    });
    expect(changes).toEqual([]);
    active = true;
    expect(await platforms.verify('youtube')).toMatchObject({ state: 'live' });
    await platforms.stop('youtube');
    expect(changes).toEqual(['live', 'complete']);
  });

  it('moves a monitored Dual Stream broadcast from ready to live after both encoders are active', async () => {
    saved.youtube = {
      accessToken: 'access',
      preparedVideoId: youtubeId,
      verticalKey: 'vertical',
    };
    let lifeCycleStatus = 'ready';
    const changes: string[] = [];
    fetchMock.mockImplementation((input) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/liveStreams')) {
        const id = url.searchParams.get('id');
        if (id)
          return Promise.resolve(
            response({
              items: [{ id, status: { streamStatus: 'active' } }],
            }),
          );
        return Promise.resolve(
          response({
            items: [
              {
                id: 'vertical',
                snippet: { title: 'Streaming panel vertical' },
                status: { streamStatus: 'active' },
              },
            ],
          }),
        );
      }
      const broadcast = () => ({
        id: youtubeId,
        contentDetails: {
          boundStreamId: 'encoder',
          enableAutoStart: true,
          enableAutoStop: true,
          monitorStream: { enableMonitorStream: true },
        },
        status: { lifeCycleStatus },
      });
      if (url.pathname.endsWith('/transition')) {
        lifeCycleStatus = url.searchParams.get('broadcastStatus')!;
        changes.push(lifeCycleStatus);
        return Promise.resolve(response(broadcast()));
      }
      return Promise.resolve(response({ items: [broadcast()] }));
    });
    expect(await platforms.verify('youtube')).toMatchObject({ state: 'live' });
    expect(changes).toEqual(['testing', 'live']);
  });

  it('hands Twitch EventSub over without resubscribing or duplicating messages', async () => {
    saved.twitch = { accessToken: 'access' };
    fetchMock.mockImplementation((input) => {
      const url = requestUrl(input);
      if (url.pathname === '/oauth2/validate')
        return Promise.resolve(
          response({
            client_id: 'twitch-id',
            user_id: '120',
            login: 'streamer',
            scopes: ['user:read:chat', 'channel:manage:broadcast'],
          }),
        );
      if (url.pathname === '/helix/eventsub/subscriptions')
        return Promise.resolve(response({}, 202));
      return Promise.resolve(
        response({ data: [{ user_id: '120', type: 'live' }] }),
      );
    });
    expect(await platforms.verify('twitch')).toMatchObject({ state: 'live' });
    await flush();
    const first = sockets[0];
    const welcome = (id: string) => ({
      metadata: { message_type: 'session_welcome' },
      payload: { session: { id, keepalive_timeout_seconds: 10 } },
    });
    const message = {
      metadata: {
        message_type: 'notification',
        message_timestamp: '2026-12-16T13:00:00Z',
      },
      payload: {
        subscription: { type: 'channel.chat.message' },
        event: {
          broadcaster_user_id: '120',
          message_id: 'chat-item',
          chatter_user_name: 'Viewer',
          message: { text: 'Hi!' },
        },
      },
    };
    first.frame(welcome('session-1'));
    await flush();
    first.frame(message);
    first.frame({
      metadata: { message_type: 'session_reconnect' },
      payload: {
        session: {
          reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?transfer=1',
        },
      },
    });
    expect(first.closed).toBe(false);
    expect(sockets[1].url).toContain('transfer=1');
    sockets[1].frame(welcome('session-2'));
    sockets[1].frame(message);
    expect(first.closed).toBe(true);
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        requestUrl(url).pathname.endsWith('/eventsub/subscriptions'),
      ),
    ).toHaveLength(1);
    expect(platforms.messages()).toEqual([
      {
        id: 'chat-item',
        platform: 'twitch',
        author: 'Viewer',
        text: 'Hi!',
        timestamp: '2026-12-16T13:00:00.000Z',
      },
    ]);
  });

  it('uses VK public history and the documented Centrifugo subscription handshake', async () => {
    saved.vk = { accessToken: 'access' };
    fetchMock.mockImplementation((input) => {
      const url = requestUrl(input);
      const line = {
        id: 1,
        created_at: 1700000000,
        author: { nick: 'Viewer' },
        parts: [{ text: { content: 'Привет' } }],
      };
      const data = {
        '/v1/current_user': { channel: { url: 'streamer' } },
        '/v1/channel': {
          channel: {
            status: 'online',
            web_socket_channels: { chat: 'public:chat' },
          },
        },
        '/v1/websocket/token': { token: 'jwt' },
        '/v1/chat/messages': {
          chat_messages: [line, { ...line, id: 2, is_private: true }],
        },
      }[url.pathname];
      return Promise.resolve(response({ data }));
    });
    expect(await platforms.verify('vk')).toMatchObject({ state: 'live' });
    await flush();
    const ws = sockets[0];
    expect(ws.url).toContain('cf_protocol_version=v2');
    ws.dispatchEvent(new Event('open'));
    ws.frame({ id: 1, connect: { ping: 20, pong: true } });
    ws.frame({ id: 2, subscribe: {} });
    ws.frame({});
    expect(ws.sent.map((entry) => JSON.parse(entry) as unknown)).toEqual([
      { id: 1, connect: { token: 'jwt' } },
      { id: 2, subscribe: { channel: 'public:chat' } },
      {},
    ]);
    expect(platforms.messages()).toEqual([
      expect.objectContaining({
        platform: 'vk',
        author: 'Viewer',
        text: 'Привет',
      }),
    ]);
  });

  it('rejects unknown platforms and does not query any API', async () => {
    expect(platforms.oauthAvailable('unknown')).toBe(false);
    expect(() => platforms.authorize('unknown')).toThrow('не поддерживается');
    await expect(platforms.prepare('unknown', metadata)).rejects.toThrow(
      'Неизвестная площадка',
    );
    await expect(platforms.verify('unknown')).rejects.toThrow(
      'Неизвестная площадка',
    );
    await expect(platforms.stop('unknown')).rejects.toThrow(
      'Неизвестная площадка',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps chat bounded and deduplicates messages even after ring eviction', () => {
    const ring = new ChatRing();
    const message = {
      platform: 'twitch' as const,
      author: 'Viewer',
      text: 'Hi!',
      timestamp: '2026-12-16T13:00:00.000Z',
    };
    for (let id = 0; id <= 200; id++) ring.push({ ...message, id: `${id}` });
    ring.push({ ...message, id: '0' });
    expect(ring.messages()).toHaveLength(200);
    expect(ring.messages()[0].id).toBe('1');
    expect(ring.messages().some((entry) => entry.id === '0')).toBe(false);
  });
});
