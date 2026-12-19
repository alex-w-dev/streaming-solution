import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractDamageIcon, iconFallbacks, parseAtlas } from './damage-icons';
import { DamageService, parseDamageEvent } from './damage.service';
import { gameDirectory } from './vehicle-icons';

const battle = {
  active: true,
  nation: 'ussr',
  tag: 'R04_T-34',
  name: 'Т-34',
  health: 320,
  maxHealth: 460,
  alive: true,
  destroyed: false,
  crewDead: false,
  fire: false,
  stun: false,
  modules: [
    { id: 'engine', state: 'critical', repair: 0.4, repairSeconds: 6 },
    { id: 'ammoBay', state: 'normal' },
  ],
  crew: [
    { id: 'commander', state: 'destroyed' },
    { id: 'driver', state: 'normal' },
  ],
};

describe('damage pipeline', () => {
  afterEach(() => {
    delete process.env.LOCALAPPDATA;
    delete process.env.STREAMING_DATA_DIR;
  });

  it('rejects a broken damage payload', () => {
    expect(() => parseDamageEvent({ active: true, tag: 'R04_T-34' })).toThrow(
      'Некорректный танк',
    );
    expect(
      parseDamageEvent({
        ...battle,
        health: 900,
      }),
    ).toMatchObject({
      health: 460,
      maxHealth: 460,
    });
    expect(
      parseDamageEvent({
        ...battle,
        health: 900,
      }).modules[0],
    ).toEqual({ id: 'engine', state: 'critical', repair: 0.4, repairSeconds: 6 });
  });

  it('stores the latest battle snapshot and clears it after the fight', () => {
    const service = new DamageService();
    const seen: boolean[] = [];
    service.onChange((state) => seen.push(state.active));
    expect(service.accept(battle)).toMatchObject({
      active: true,
      name: 'Т-34',
      health: 320,
    });
    expect(service.current().crew[0]).toEqual({
      id: 'commander',
      state: 'destroyed',
    });
    expect(service.accept({ active: false })).toMatchObject({
      active: false,
      modules: [],
      crew: [],
    });
    expect(seen).toEqual([true, false]);
    service.onModuleDestroy();
  });

  it('reads a fallback file written while the panel was down', () => {
    const root = mkdtempSync(join(tmpdir(), 'damage-'));
    process.env.LOCALAPPDATA = root;
    const folder = join(root, 'streaming-solution');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'current-damage.json'), JSON.stringify(battle));
    const service = new DamageService();
    service.onModuleInit();
    expect(service.current()).toMatchObject({
      active: true,
      tag: 'R04_T-34',
      health: 320,
    });
    service.onModuleDestroy();
  });

  it('reads standard damage-panel sprites and rejects unsafe icon names', () => {
    const sprites = parseAtlas(`
      <SubTexture>
        <name> ammoBay </name>
        <x> 708 </x>
        <y> 2341 </y>
        <width> 46 </width>
        <height> 40 </height>
      </SubTexture>
    `);
    expect(sprites.get('ammoBay')).toEqual({
      x: 708,
      y: 2341,
      width: 46,
      height: 40,
    });
    expect(iconFallbacks('../engine')).toEqual([]);
    expect(iconFallbacks('engine_red')).toEqual([
      'engine_red',
      'engine_orange',
      'engine_critical',
      'engine',
    ]);
    expect(iconFallbacks('damageDealt')).toEqual(['damageDealt']);
    expect(iconFallbacks('ribbonsDamage')).toEqual(['ribbonsDamage']);
    expect(iconFallbacks('ribbonsArmor')).toEqual(['ribbonsArmor']);
    expect(iconFallbacks('damageLog_assist_16x16')).toEqual([
      'damageLog_assist_16x16',
    ]);
  });

  it('keeps the OBS preview flag after a battle snapshot', () => {
    const root = mkdtempSync(join(tmpdir(), 'damage-preview-'));
    process.env.STREAMING_DATA_DIR = root;
    const service = new DamageService();
    service.onModuleInit();
    expect(service.setPreview({ preview: true })).toMatchObject({
      active: false,
      preview: true,
    });
    expect(service.accept(battle)).toMatchObject({
      active: true,
      preview: true,
    });
    expect(service.accept({ active: false })).toMatchObject({
      active: false,
      preview: true,
    });
    expect(service.setPreview({ variant: 'no-turret' })).toMatchObject({
      preview: true,
      previewVariant: 'no-turret',
    });
    expect(service.setPreview({ preview: false }).preview).toBe(false);
    expect(service.current().previewVariant).toBe('no-turret');
    service.onModuleDestroy();
  });

  it('keeps nickname, tank short name and battle damage totals', () => {
    expect(
      parseDamageEvent({
        ...battle,
        playerName: 'САНЯ_В_ЗАСВЕТЕ',
        clanTag: 'ЗАСВЕТ',
        shortName: 'Т-34',
        damageDealt: 1240,
        damageBlocked: 860,
        damageAssist: 310,
      }),
    ).toMatchObject({
      playerName: 'САНЯ_В_ЗАСВЕТЕ',
      clanTag: 'ЗАСВЕТ',
      shortName: 'Т-34',
      damageDealt: 1240,
      damageBlocked: 860,
      damageAssist: 310,
    });
    expect(parseDamageEvent(battle)).toMatchObject({
      damageDealt: 0,
      damageBlocked: 0,
      damageAssist: 0,
      shortName: 'Т-34',
    });
  });

  it('crops a ready client icon when the game atlas is installed', async () => {
    if (!existsSync(join(gameDirectory(), 'res', 'packages', 'gui-part1.pkg')))
      return;
    const directory = mkdtempSync(join(tmpdir(), 'damage-icon-'));
    const path = await extractDamageIcon('ammoBay', directory);
    expect(path).toBeTruthy();
    const png = readFileSync(path as string);
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  });

  it('keeps orange and red damage icons distinct from the normal sprite', async () => {
    if (!existsSync(join(gameDirectory(), 'res', 'packages', 'gui-part1.pkg')))
      return;
    const directory = mkdtempSync(join(tmpdir(), 'damage-state-icon-'));
    const normal = await extractDamageIcon('driver', directory);
    const orange = await extractDamageIcon('driver_orange', directory);
    const red = await extractDamageIcon('driver_red', directory);
    const gunOrange = await extractDamageIcon('gun_orange', directory);
    expect(normal && orange && red && gunOrange).toBeTruthy();
    expect(readFileSync(orange as string).equals(readFileSync(normal as string))).toBe(false);
    expect(readFileSync(red as string).equals(readFileSync(orange as string))).toBe(false);
    expect(readFileSync(gunOrange as string).equals(readFileSync((await extractDamageIcon('gun', directory)) as string))).toBe(false);
  });
});
