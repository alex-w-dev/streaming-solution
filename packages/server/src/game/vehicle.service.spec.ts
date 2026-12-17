import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { downloadBackground, normalizeBackground, parseImageUrl } from './image-convert';
import { LocalGameGuard } from './local-game.guard';
import { Obs } from '../streaming/obs';
import {
  parseVehicleEvent,
  VehicleService,
} from './vehicle.service';
import { extractVehicleIcon } from './vehicle-icons';
import { readZipEntry } from './zip-entry';

function storedZip(entryName: string, data: Buffer) {
  const name = Buffer.from(entryName, 'utf8');
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  const centralOffset = local.length + name.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, name, data, central, name, eocd]);
}

function guardContext(request: {
  method: string;
  headers: Record<string, string | undefined>;
  socket: { remoteAddress?: string };
}) {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as never;
}

describe('vehicle pipeline', () => {
  const roots: string[] = [];

  afterEach(() => {
    delete process.env.STREAMING_DATA_DIR;
    delete process.env.WOT_GAME_DIR;
    delete process.env.DEFAULT_INTERIOR_IMAGE;
    delete process.env.LOCALAPPDATA;
  });

  function tempRoot() {
    const root = mkdtempSync(join(tmpdir(), 'vehicle-'));
    roots.push(root);
    return root;
  }

  it('rejects a broken vehicle payload', () => {
    expect(() => parseVehicleEvent({ tag: 'R04_T-34' })).toThrow('Некорректный танк');
    expect(
      parseVehicleEvent({
        nation: 'ussr',
        tag: 'R04_T-34',
        name: 'Т-34',
        level: 5,
        context: 'hangar',
      }),
    ).toEqual({
      nation: 'ussr',
      tag: 'R04_T-34',
      name: 'Т-34',
      level: 5,
      context: 'hangar',
    });
  });

  it('reads a stored zip entry', async () => {
    const root = tempRoot();
    const zipPath = join(root, 'gui-part1.pkg');
    const png = Buffer.from('png-bytes');
    writeFileSync(zipPath, storedZip('gui/maps/icons/vehicle/420x307/r04_t_34.png', png));
    await expect(
      readZipEntry(zipPath, 'gui/maps/icons/vehicle/420x307/r04_t_34.png'),
    ).resolves.toEqual(png);
  });

  it('extracts a client icon and falls back to the default interior', async () => {
    const root = tempRoot();
    const gameDir = join(root, 'game');
    const packages = join(gameDir, 'res', 'packages');
    mkdirSync(packages, { recursive: true });
    writeFileSync(
      join(packages, 'gui-part2.pkg'),
      storedZip(
        'gui/maps/icons/vehicle/420x307/r04_t_34.png',
        Buffer.from('t34-icon'),
      ),
    );
    process.env.WOT_GAME_DIR = gameDir;
    const icons = join(root, 'icons');
    await expect(extractVehicleIcon('ussr', 'R04_T-34', icons, gameDir)).resolves.toBe(
      join(icons, 'ussr-R04_T-34.png'),
    );
    expect(readFileSync(join(icons, 'ussr-R04_T-34.png'), 'utf8')).toBe('t34-icon');
    await expect(
      extractVehicleIcon('usa', 'Missing_Tank', icons, gameDir),
    ).resolves.toBeNull();
  });

  it('updates only the interior OBS source from a local background', async () => {
    const root = tempRoot();
    const dataDir = join(root, 'data');
    const gameDir = join(root, 'game');
    const backgrounds = join(dataDir, 'vehicle-backgrounds');
    mkdirSync(join(gameDir, 'res', 'packages'), { recursive: true });
    mkdirSync(backgrounds, { recursive: true });
    writeFileSync(
      join(gameDir, 'res', 'packages', 'gui-part1.pkg'),
      storedZip(
        'gui/maps/icons/vehicle/420x307/r04_t_34.png',
        Buffer.from('t34-icon'),
      ),
    );
    const custom = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    writeFileSync(join(backgrounds, 'ussr-R04_T-34.png'), custom);
    const fallback = join(root, 'default.jpeg');
    writeFileSync(fallback, Buffer.from([0xff, 0xd8, 0xff, 0x00]));
    process.env.STREAMING_DATA_DIR = dataDir;
    process.env.WOT_GAME_DIR = gameDir;
    process.env.DEFAULT_INTERIOR_IMAGE = fallback;
    process.env.LOCALAPPDATA = join(root, 'local');

    const setImageFile = jest
      .spyOn(Obs.prototype, 'setImageFile')
      .mockResolvedValue(undefined);
    const service = new VehicleService();
    service.onModuleInit();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));

    await service.accept({
      nation: 'ussr',
      tag: 'R04_T-34',
      name: 'Т-34',
      context: 'hangar',
    });
    expect(setImageFile).toHaveBeenCalledWith(
      'фон интерьер танка',
      join(backgrounds, 'ussr-R04_T-34.png'),
      expect.objectContaining({
        defaultFile: join(dataDir, 'vehicle-icons', 'default-interior.jpeg'),
        layoutFile: join(dataDir, 'obs-interior-layout.json'),
      }),
    );
    expect(service.current().usingDefault).toBe(false);
    expect(service.list().vehicles.some((item) => item.tag === 'R04_T-34')).toBe(
      true,
    );

    await service.accept({
      nation: 'usa',
      tag: 'Missing_Tank',
      name: 'Нет такого',
      context: 'battle',
    });
    expect(setImageFile).toHaveBeenLastCalledWith(
      'фон интерьер танка',
      join(dataDir, 'vehicle-icons', 'default-interior.jpeg'),
      expect.objectContaining({
        defaultFile: join(dataDir, 'vehicle-icons', 'default-interior.jpeg'),
        layoutFile: join(dataDir, 'obs-interior-layout.json'),
      }),
    );
    expect(service.current().usingDefault).toBe(true);

    const uploaded = Buffer.from([0xff, 0xd8, 0xff, 0x11, 0x22]);
    await service.saveBackground('usa', 'Missing_Tank', uploaded);
    expect(setImageFile).toHaveBeenLastCalledWith(
      'фон интерьер танка',
      join(backgrounds, 'usa-Missing_Tank.jpg'),
      expect.objectContaining({
        defaultFile: join(dataDir, 'vehicle-icons', 'default-interior.jpeg'),
        layoutFile: join(dataDir, 'obs-interior-layout.json'),
      }),
    );
    expect(service.current().usingDefault).toBe(false);
    service.onModuleDestroy();
    setImageFile.mockRestore();
  });

  it('converts webp to jpeg and accepts an image url', async () => {
    const root = tempRoot();
    const webp = join(root, 'tank.webp');
    const made = spawnSync(
      'ffmpeg',
      ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=64x32', '-frames:v', '1', webp],
      { windowsHide: true },
    );
    expect(made.status).toBe(0);
    const converted = await normalizeBackground(readFileSync(webp));
    expect(converted.kind).toBe('jpg');
    expect(converted.body.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))).toBe(
      true,
    );
    expect(() => parseImageUrl('file:///tmp/tank.webp')).toThrow(
      'Ссылка должна начинаться с http:// или https://',
    );

    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(readFileSync(webp), {
        status: 200,
        headers: { 'content-type': 'image/webp' },
      }),
    );
    await expect(
      downloadBackground('https://example.com/tank.webp'),
    ).resolves.toEqual(readFileSync(webp));
    fetchMock.mockRestore();

    const dataDir = join(root, 'data');
    const fallback = join(root, 'default.jpeg');
    writeFileSync(fallback, Buffer.from([0xff, 0xd8, 0xff, 0x00]));
    process.env.STREAMING_DATA_DIR = dataDir;
    process.env.DEFAULT_INTERIOR_IMAGE = fallback;
    process.env.LOCALAPPDATA = join(root, 'local');
    const setImageFile = jest
      .spyOn(Obs.prototype, 'setImageFile')
      .mockResolvedValue(undefined);
    const service = new VehicleService();
    service.onModuleInit();
    await service.accept({
      nation: 'usa',
      tag: 'Missing_Tank',
      name: 'Нет такого',
      context: 'hangar',
    });
    const fetchAgain = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(readFileSync(webp), {
        status: 200,
        headers: { 'content-type': 'image/webp' },
      }),
    );
    await service.saveBackgroundFromUrl('usa', 'Missing_Tank', {
      url: 'https://example.com/tank.webp',
    });
    expect(service.current().usingDefault).toBe(false);
    expect(
      readFileSync(join(dataDir, 'vehicle-backgrounds', 'usa-Missing_Tank.jpg'))
        .subarray(0, 3)
        .equals(Buffer.from('ffd8ff', 'hex')),
    ).toBe(true);
    fetchAgain.mockRestore();
    service.onModuleDestroy();
    setImageFile.mockRestore();
  });

  it('allows localhost and rejects a foreign address', () => {
    const guard = new LocalGameGuard();
    expect(
      guard.canActivate(
        guardContext({
          method: 'POST',
          headers: { host: '127.0.0.1:3000' },
          socket: { remoteAddress: '127.0.0.1' },
        }),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        guardContext({
          method: 'POST',
          headers: { host: '127.0.0.1:3000' },
          socket: { remoteAddress: '10.0.0.8' },
        }),
      ),
    ).toBe(false);
  });
});
