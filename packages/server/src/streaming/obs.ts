import OBSWebSocket from 'obs-websocket-js/json';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface ObsStatus {
  horizontal?: boolean;
  vertical?: boolean;
  error?: string;
}

export interface ObsConfig {
  url?: string;
  password?: string;
  verticalOutput?: string;
  width?: number;
  height?: number;
}

const vendorName = 'aitum-vertical-canvas';

export function localObsConfig(): ObsConfig {
  if (!process.env.APPDATA) return {};
  try {
    const config = JSON.parse(
      readFileSync(
        join(
          process.env.APPDATA,
          'obs-studio',
          'plugin_config',
          'obs-websocket',
          'config.json',
        ),
        'utf8',
      ),
    ) as { server_port?: number; server_password?: string };
    return {
      url: `ws://127.0.0.1:${config.server_port || 4455}`,
      password: config.server_password,
    };
  } catch {
    return {};
  }
}

export class Obs {
  constructor(private readonly config: ObsConfig) {}

  private async connect<T>(
    run: (client: OBSWebSocket) => Promise<T>,
    timeout = 4500,
  ) {
    const client = new OBSWebSocket();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        client
          .connect(
            this.config.url ?? 'ws://127.0.0.1:4455',
            this.config.password,
          )
          .then(() => run(client)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Таймаут OBS')), timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      void client.disconnect().catch(() => undefined);
    }
  }

  private async vertical(client: OBSWebSocket, requestType: string) {
    const suite = await client
      .call('CallVendorRequest', {
        vendorName: 'aitum-stream-suite',
        requestType: 'get_outputs',
      })
      .catch(() => undefined);
    if (suite) {
      const outputName = this.config.verticalOutput ?? 'Vertical Stream';
      const data = suite.responseData as {
        success?: boolean;
        outputs?: Array<{
          name: string;
          type: string;
          active?: boolean;
          reconnecting?: boolean;
        }>;
      };
      const output = data?.outputs?.find(
        (candidate) =>
          candidate.name === outputName && candidate.type === 'stream',
      );
      if (!data?.success || !output)
        throw new Error('В Aitum Stream Suite не найден вертикальный выход');
      if (requestType === 'status')
        return !!(output.active || output.reconnecting);
      const result = await client.call('CallVendorRequest', {
        vendorName: 'aitum-stream-suite',
        requestType:
          requestType === 'start_streaming' ? 'start_output' : 'stop_output',
        requestData: { output: outputName },
      });
      if (!(result.responseData as { success?: boolean })?.success)
        throw new Error('Aitum Stream Suite не принял команду');
      return true;
    }

    const result = await client.call('CallVendorRequest', {
      vendorName,
      requestType,
      requestData: {
        width: this.config.width ?? 1080,
        height: this.config.height ?? 1920,
      },
    });
    const data = result.responseData as {
      success?: boolean;
      streaming?: boolean;
    };
    if (!data?.success)
      throw new Error('В Aitum нет настроенной вертикальной сцены');
    return !!data.streaming;
  }

  async status(): Promise<ObsStatus> {
    try {
      return await this.connect(async (client) => {
        const horizontal = (await client.call('GetStreamStatus')).outputActive;
        try {
          return {
            horizontal,
            vertical: await this.vertical(client, 'status'),
          };
        } catch {
          return {
            horizontal,
            error: 'Aitum Vertical недоступен или не совпадает размер сцены',
          };
        }
      });
    } catch {
      return {
        error: 'OBS WebSocket недоступен: проверьте OBS, порт и пароль',
      };
    }
  }

  async set(format: 'horizontal' | 'vertical', active: boolean) {
    await this.connect(async (client) => {
      const state = async () =>
        format === 'horizontal'
          ? (await client.call('GetStreamStatus')).outputActive
          : this.vertical(client, 'status');
      if ((await state()) === active) return;
      if (format === 'horizontal')
        await client.call(active ? 'StartStream' : 'StopStream');
      else {
        await this.vertical(
          client,
          active ? 'start_streaming' : 'stop_streaming',
        );
      }
      for (let attempt = 0; attempt < 20; attempt++) {
        await delay(400);
        if ((await state()) === active) return;
      }
      throw new Error('OBS не подтвердил состояние выхода');
    }, 11_000).catch(() => {
      throw new Error(
        `OBS: не удалось ${active ? 'запустить' : 'остановить'} ${format === 'horizontal' ? '16:9' : '9:16'}`,
      );
    });
  }
}
