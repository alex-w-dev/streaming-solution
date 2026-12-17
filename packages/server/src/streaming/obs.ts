import OBSWebSocket from 'obs-websocket-js/json';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  fitTransform,
  frameFromTransform,
  alreadyFitted,
  imageSizeFile,
  sameFile,
  sameImageSize,
  type InteriorFrame,
  type SceneItemTransform,
} from './obs-layout';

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
  interiorSource?: string;
}

export interface ImageFitOptions {
  defaultFile: string;
  layoutFile: string;
}

interface CanvasInfo {
  canvasUuid?: string;
}

interface SceneInfo {
  sceneName?: string;
  sceneUuid?: string;
}

interface SceneItemInfo {
  sourceName?: string;
  sourceUuid?: string;
  sceneItemId?: number;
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

  async setImageFile(
    inputName: string,
    file: string,
    fit?: ImageFitOptions,
  ) {
    await this.connect(async (client) => {
      const frames = fit
        ? await this.prepareFrames(client, inputName, fit)
        : [];
      const size = imageSizeFile(file);
      if (!fit || !frames.length || !size) {
        await client.call('SetInputSettings', {
          inputName,
          inputSettings: { file },
          overlay: true,
        });
        return;
      }

      const bufferName = `${inputName} буфер`;
      await this.ensureBuffer(client, bufferName, frames, file);
      const originalItems = await this.sceneItems(client, inputName);
      const bufferItems = await this.sceneItems(client, bufferName);
      const originalVisible = await this.anyEnabled(client, originalItems);
      const activeName = originalVisible ? inputName : bufferName;
      const nextName = originalVisible ? bufferName : inputName;
      const activeItems = originalVisible ? originalItems : bufferItems;
      const nextItems = originalVisible ? bufferItems : originalItems;
      const activeFile = await this.inputFile(client, activeName);
      const targets = frames.map((frame) => ({
        frame,
        fitted: fitTransform(frame, size.width, size.height),
      }));
      if (sameFile(activeFile, file)) {
        const ready = targets.every(({ frame, fitted }) => {
          const item = activeItems.find(
            (candidate) =>
              candidate.canvasUuid === frame.canvasUuid &&
              candidate.sceneUuid === frame.sceneUuid,
          );
          return item ? alreadyFitted(item.transform, fitted, size) : false;
        });
        if (ready) return;
        await this.fitItems(client, activeItems, targets, size);
        return;
      }

      await client.call('SetInputSettings', {
        inputName: nextName,
        inputSettings: { file },
        overlay: true,
      });
      if (!nextItems[0] || !(await this.waitForImage(client, nextItems[0], size)))
        throw new Error('OBS не загрузил новый фон');
      await this.fitItems(client, nextItems, targets, size);
      try {
        await this.setItemsEnabled(client, nextItems, true);
        await this.setItemsEnabled(client, activeItems, false);
      } catch (error) {
        await this.setItemsEnabled(client, activeItems, true).catch(
          () => undefined,
        );
        await this.setItemsEnabled(client, nextItems, false).catch(
          () => undefined,
        );
        throw error;
      }
    }, 8000);
  }

  private async inputFile(client: OBSWebSocket, inputName: string) {
    const settings = await client.call('GetInputSettings', { inputName });
    return typeof settings.inputSettings?.file === 'string'
      ? settings.inputSettings.file
      : '';
  }

  private async anyEnabled(
    client: OBSWebSocket,
    items: Array<{
      canvasUuid: string;
      sceneUuid: string;
      sceneItemId: number;
    }>,
  ) {
    for (const item of items) {
      const enabled = await client.call('GetSceneItemEnabled', {
        canvasUuid: item.canvasUuid,
        sceneUuid: item.sceneUuid,
        sceneItemId: item.sceneItemId,
      });
      if (enabled.sceneItemEnabled) return true;
    }
    return false;
  }

  private async setItemsEnabled(
    client: OBSWebSocket,
    items: Array<{
      canvasUuid: string;
      sceneUuid: string;
      sceneItemId: number;
    }>,
    enabled: boolean,
  ) {
    for (const item of items) {
      await client.call('SetSceneItemEnabled', {
        canvasUuid: item.canvasUuid,
        sceneUuid: item.sceneUuid,
        sceneItemId: item.sceneItemId,
        sceneItemEnabled: enabled,
      });
    }
  }

  private async fitItems(
    client: OBSWebSocket,
    items: Array<{
      canvasUuid: string;
      sceneUuid: string;
      sceneItemId: number;
    }>,
    targets: Array<{ frame: InteriorFrame; fitted: ReturnType<typeof fitTransform> }>,
    size: { width: number; height: number },
  ) {
    for (const item of items) {
      const target = targets.find(
        (candidate) =>
          candidate.frame.canvasUuid === item.canvasUuid &&
          candidate.frame.sceneUuid === item.sceneUuid,
      );
      const fitted =
        target?.fitted ??
        fitTransform(
          {
            canvasUuid: item.canvasUuid,
            sceneUuid: item.sceneUuid,
            sceneItemId: item.sceneItemId,
            alignment: 5,
            positionX: 0,
            positionY: 0,
            rotation: 0,
            scaleSignX: 1,
            scaleSignY: 1,
            width: size.width,
            height: size.height,
          },
          size.width,
          size.height,
        );
      await client.call('SetSceneItemTransform', {
        canvasUuid: item.canvasUuid,
        sceneUuid: item.sceneUuid,
        sceneItemId: item.sceneItemId,
        sceneItemTransform: {
          alignment: fitted.alignment,
          positionX: fitted.positionX,
          positionY: fitted.positionY,
          rotation: fitted.rotation,
          scaleX: fitted.scaleX,
          scaleY: fitted.scaleY,
          cropLeft: fitted.cropLeft,
          cropRight: fitted.cropRight,
          cropTop: fitted.cropTop,
          cropBottom: fitted.cropBottom,
        },
      });
    }
  }

  private async ensureBuffer(
    client: OBSWebSocket,
    bufferName: string,
    frames: InteriorFrame[],
    file: string,
  ) {
    let inputs = ((await client.call('GetInputList')).inputs ?? []) as Array<{
      inputName?: string;
      inputUuid?: string;
    }>;
    if (!inputs.some((input) => input.inputName === bufferName)) {
      const first = frames[0];
      await client.call('CreateInput', {
        canvasUuid: first.canvasUuid,
        sceneUuid: first.sceneUuid,
        inputName: bufferName,
        inputKind: 'image_source',
        inputSettings: { file },
        sceneItemEnabled: false,
      });
      inputs = ((await client.call('GetInputList')).inputs ?? []) as Array<{
        inputName?: string;
        inputUuid?: string;
      }>;
    }
    const sourceUuid = inputs.find(
      (input) => input.inputName === bufferName,
    )?.inputUuid;
    if (!sourceUuid) throw new Error('Не удалось создать буфер фона OBS');
    for (const frame of frames) {
      const items = ((await client.call('GetSceneItemList', {
        canvasUuid: frame.canvasUuid,
        sceneUuid: frame.sceneUuid,
      })).sceneItems ?? []) as SceneItemInfo[];
      let sceneItemId = items.find(
        (item) =>
          item.sourceName === bufferName || item.sourceUuid === sourceUuid,
      )?.sceneItemId;
      if (sceneItemId == null) {
        sceneItemId = (
          await client.call('CreateSceneItem', {
            canvasUuid: frame.canvasUuid,
            sceneUuid: frame.sceneUuid,
            sourceUuid,
            sceneItemEnabled: false,
          })
        ).sceneItemId;
      }
      const index = await client.call('GetSceneItemIndex', {
        canvasUuid: frame.canvasUuid,
        sceneUuid: frame.sceneUuid,
        sceneItemId: frame.sceneItemId,
      });
      await client.call('SetSceneItemIndex', {
        canvasUuid: frame.canvasUuid,
        sceneUuid: frame.sceneUuid,
        sceneItemId,
        sceneItemIndex: index.sceneItemIndex,
      });
    }
  }

  private readLayout(path: string): InteriorFrame[] {
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8')) as {
        frames?: InteriorFrame[];
      };
      return Array.isArray(saved.frames) ? saved.frames : [];
    } catch {
      return [];
    }
  }

  private writeLayout(path: string, frames: InteriorFrame[]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ frames }));
  }

  private async sceneItems(client: OBSWebSocket, inputName: string) {
    const canvases = ((await client.call('GetCanvasList')).canvases ??
      []) as CanvasInfo[];
    const found: Array<{
      canvasUuid: string;
      sceneUuid: string;
      sceneItemId: number;
      transform: SceneItemTransform;
    }> = [];
    for (const canvas of canvases) {
      if (!canvas.canvasUuid) continue;
      const scenes = ((await client.call('GetSceneList', {
        canvasUuid: canvas.canvasUuid,
      })).scenes ?? []) as SceneInfo[];
      for (const scene of scenes) {
        if (!scene.sceneUuid) continue;
        const items = ((await client.call('GetSceneItemList', {
          canvasUuid: canvas.canvasUuid,
          sceneUuid: scene.sceneUuid,
        })).sceneItems ?? []) as SceneItemInfo[];
        for (const item of items) {
          if (item.sceneItemId == null) continue;
          if (item.sourceName !== inputName) continue;
          const transform = (
            await client.call('GetSceneItemTransform', {
              canvasUuid: canvas.canvasUuid,
              sceneUuid: scene.sceneUuid,
              sceneItemId: item.sceneItemId,
            })
          ).sceneItemTransform as SceneItemTransform;
          found.push({
            canvasUuid: canvas.canvasUuid,
            sceneUuid: scene.sceneUuid,
            sceneItemId: item.sceneItemId,
            transform,
          });
        }
      }
    }
    return found;
  }

  private async prepareFrames(
    client: OBSWebSocket,
    inputName: string,
    fit: ImageFitOptions,
  ) {
    const defaultSize = imageSizeFile(fit.defaultFile);
    if (!defaultSize) return this.readLayout(fit.layoutFile);
    const items = await this.sceneItems(client, inputName);
    if (!items.length) return [];
    const showingDefault = items.every((item) =>
      sameImageSize(item.transform, defaultSize),
    );
    const saved = this.readLayout(fit.layoutFile);
    if (!showingDefault && saved.length) {
      return items.map((item) => {
        const previous = saved.find(
          (frame) =>
            frame.canvasUuid === item.canvasUuid &&
            frame.sceneUuid === item.sceneUuid,
        );
        return previous
          ? { ...previous, sceneItemId: item.sceneItemId }
          : frameFromTransform(
              item.canvasUuid,
              item.sceneUuid,
              item.sceneItemId,
              item.transform,
              defaultSize,
            );
      }).filter((frame): frame is InteriorFrame => Boolean(frame));
    }
    const frames = items
      .map((item) =>
        frameFromTransform(
          item.canvasUuid,
          item.sceneUuid,
          item.sceneItemId,
          item.transform,
          defaultSize,
        ),
      )
      .filter((frame): frame is InteriorFrame => Boolean(frame));
    if (frames.length) this.writeLayout(fit.layoutFile, frames);
    return frames;
  }

  private async waitForImage(
    client: OBSWebSocket,
    frame: {
      canvasUuid: string;
      sceneUuid: string;
      sceneItemId: number;
    },
    size: { width: number; height: number },
  ) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const transform = (
        await client.call('GetSceneItemTransform', {
          canvasUuid: frame.canvasUuid,
          sceneUuid: frame.sceneUuid,
          sceneItemId: frame.sceneItemId,
        })
      ).sceneItemTransform as SceneItemTransform;
      if (sameImageSize(transform, size)) return true;
      await delay(16);
    }
    return false;
  }
}
