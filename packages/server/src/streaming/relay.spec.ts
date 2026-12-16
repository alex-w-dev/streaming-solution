import { Relay, streamAddress, type RelayConfig } from './relay';

const config: RelayConfig = {
  apiUrl: 'http://10.77.42.1:8080',
  username: 'test',
  password: 'not-a-real-password',
  internalRtmp: 'rtmp://10.77.42.1:1935/live',
  ingestRtmp: 'rtmp://10.77.42.1:1935/live',
  rtmpToken: 'test token',
};

describe('Relay', () => {
  const json = (body: object, status = 200) =>
    new Response(JSON.stringify(body), { status });
  afterEach(() => jest.restoreAllMocks());

  it('creates an independent passthrough job for the requested OBS format', async () => {
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ access_token: 'test' }))
      .mockResolvedValueOnce(json({}, 201));
    const relay = new Relay('FirstVDS', config);
    await relay.start('test-id', 'vertical', 'rtmps://example.net/live/key');
    const [url, request] = fetcher.mock.calls[1];
    expect(String(url)).toBe('http://10.77.42.1:8080/api/v3/process');
    expect(JSON.parse(String(request?.body))).toMatchObject({
      id: 'test-id',
      input: [
        {
          address:
            'rtmp://10.77.42.1:1935/live/vertical.stream?token=test+token',
        },
      ],
      output: [
        {
          address: 'rtmps://example.net/live/key',
          options: expect.arrayContaining(['-c', 'copy']),
        },
      ],
    });
  });

  it('refreshes an expired relay login and only reports actual output media', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ access_token: 'old' }))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ access_token: 'new' }))
      .mockResolvedValueOnce(json({ state: { exec: 'running' } }))
      .mockResolvedValueOnce(
        json({
          state: { exec: 'running', progress: { outputs: [{ frame: 3 }] } },
        }),
      );
    const relay = new Relay('FirstVDS', config);
    await expect(relay.sending('test-id')).resolves.toBe(false);
    await expect(relay.sending('test-id')).resolves.toBe(true);
  });

  it('makes retrying deletion safe after the process has already gone away', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ access_token: 'test' }))
      .mockResolvedValueOnce(json({}, 404));
    await expect(
      new Relay('FirstVDS', config).stop('test-id'),
    ).resolves.toBeUndefined();
  });

  it('preserves server-provided query parameters when adding a stream key', () => {
    expect(streamAddress('rtmps://example.net/live/?region=test', 'key')).toBe(
      'rtmps://example.net/live/key?region=test',
    );
  });
});
