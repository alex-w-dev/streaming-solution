export type Format = 'horizontal' | 'vertical';

export interface RelayConfig {
  apiUrl: string;
  username: string;
  password: string;
  internalRtmp: string;
  ingestRtmp: string;
  rtmpToken?: string;
}

export function streamAddress(base: string, name: string, token?: string) {
  const parsed = new URL(base);
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/${name}`;
  if (token) parsed.searchParams.set('token', token);
  return parsed.href;
}

export class Relay {
  private token?: Promise<string>;

  constructor(
    private readonly name: string,
    private readonly config: RelayConfig,
  ) {}

  private async request(path: string, init?: RequestInit) {
    try {
      return await fetch(new URL(path, this.config.apiUrl), {
        ...init,
        signal: AbortSignal.timeout(6000),
        redirect: 'error',
      });
    } catch {
      throw new Error(`${this.name}: API Restreamer недоступен`);
    }
  }

  private async login() {
    const response = await this.request('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: this.config.username,
        password: this.config.password,
      }),
    });
    if (!response.ok)
      throw new Error(
        `${this.name}: ошибка входа в Restreamer (${response.status})`,
      );
    const data = (await response.json()) as { access_token?: string };
    if (!data.access_token) throw new Error(`${this.name}: API не выдал токен`);
    return data.access_token;
  }

  private async api(
    path: string,
    method = 'GET',
    body?: object,
    allowMissing = false,
  ) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = (this.token ??= this.login());
      let access: string;
      try {
        access = await current;
      } catch (error) {
        if (this.token === current) this.token = undefined;
        throw error;
      }
      const response = await this.request(`/api/v3/process${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${access}`,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
      if (response.status === 401 && attempt === 0) {
        if (this.token === current) this.token = undefined;
        continue;
      }
      if (allowMissing && response.status === 404) return null;
      if (!response.ok)
        throw new Error(
          `${this.name}: операция Restreamer не выполнена (${response.status})`,
        );
      return response;
    }
    throw new Error(`${this.name}: ошибка авторизации Restreamer`);
  }

  async check() {
    await this.api('?filter=state');
  }

  ingest(format: Format) {
    return streamAddress(
      this.config.ingestRtmp,
      `${format}.stream`,
      this.config.rtmpToken,
    );
  }

  async start(id: string, format: Format, output: string) {
    await this.api('', 'POST', {
      id,
      type: 'ffmpeg',
      autostart: true,
      reconnect: true,
      reconnect_delay_seconds: 3,
      stale_timeout_seconds: 20,
      input: [
        {
          id: 'media',
          address: streamAddress(
            this.config.internalRtmp,
            `${format}.stream`,
            this.config.rtmpToken,
          ),
        },
      ],
      output: [
        {
          id: 'destination',
          address: output,
          options: [
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-c',
            'copy',
            '-f',
            'flv',
          ],
        },
      ],
    });
  }

  async stop(id: string) {
    await this.api(`/${id}`, 'DELETE', undefined, true);
  }

  async sending(id: string) {
    const response = await this.api(
      `/${id}?filter=state`,
      'GET',
      undefined,
      true,
    );
    if (!response) return false;
    const result = (await response.json()) as {
      state?: {
        exec?: string;
        progress?: { outputs?: Array<{ packet?: number; frame?: number }> };
      };
    };
    return (
      result.state?.exec === 'running' &&
      !!result.state.progress?.outputs?.some(
        (output) => (output.packet ?? 0) > 0 || (output.frame ?? 0) > 0,
      )
    );
  }
}
