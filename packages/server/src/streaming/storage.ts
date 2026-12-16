import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export class Storage {
  constructor(
    readonly directory = resolve(
      process.env.STREAMING_DATA_DIR ?? '.streaming-data',
    ),
  ) {}

  read<T>(name: string, fallback: T): T {
    try {
      return JSON.parse(readFileSync(join(this.directory, name), 'utf8')) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
      throw new Error(`Не удалось прочитать локальный файл ${name}`);
    }
  }

  write(name: string, value: unknown) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const target = join(this.directory, name);
    const staging = join(this.directory, `${name}.next`);
    writeFileSync(staging, JSON.stringify(value), { mode: 0o600 });
    renameSync(staging, target);
  }

  cover(body: Buffer) {
    const format = body
      .subarray(0, 8)
      .equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      ? 'png'
      : body.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
        ? 'jpg'
        : null;
    if (!format) return null;
    const id = `${randomUUID()}.${format}`;
    const directory = join(this.directory, 'covers');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(directory, id), body, { mode: 0o600 });
    return id;
  }

  loadCover(id: string) {
    if (!/^[\da-f-]{36}\.(png|jpg)$/.test(id)) return null;
    try {
      return {
        body: readFileSync(join(this.directory, 'covers', id)),
        type: id.endsWith('.png') ? 'image/png' : 'image/jpeg',
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
}
