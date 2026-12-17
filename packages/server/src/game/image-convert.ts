import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageKind, MAX_BACKGROUND_BYTES } from './vehicle-backgrounds';

const FETCH_TIMEOUT_MS = 20_000;

function tool(name: 'ffmpeg' | 'ffprobe') {
  return (
    process.env[name === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH']?.trim() ||
    name
  );
}

function run(command: string, args: string[]) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(command, args, { windowsHide: true });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer | string) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk: Buffer | string) => {
        stderr += chunk.toString();
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          reject(
            new Error(
              'Не найден ffmpeg: он нужен, чтобы преобразовать изображение в PNG или JPEG',
            ),
          );
          return;
        }
        reject(error);
      });
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    },
  );
}

function hasAlpha(pixFmt: string) {
  const value = pixFmt.trim().toLowerCase();
  if (!value) return true;
  if (value.startsWith('pal')) return true;
  return value.includes('a') && !value.startsWith('yuvj');
}

export function parseImageUrl(value: unknown) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('Вставьте ссылку на изображение');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Некорректная ссылка на изображение');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new Error('Ссылка должна начинаться с http:// или https://');
  return parsed;
}

export async function downloadBackground(url: string) {
  const parsed = parseImageUrl(url);
  const response = await fetch(parsed, {
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
  });
  if (!response.ok)
    throw new Error('Не удалось скачать изображение по ссылке');
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > MAX_BACKGROUND_BYTES)
    throw new Error('Изображение больше 20 МБ');
  if (!response.body) throw new Error('Пустой ответ по ссылке');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BACKGROUND_BYTES) {
      await reader.cancel();
      throw new Error('Изображение больше 20 МБ');
    }
    chunks.push(Buffer.from(value));
  }
  if (!total) throw new Error('По ссылке нет изображения');
  return Buffer.concat(chunks, total);
}

export async function normalizeBackground(body: Buffer) {
  if (!body.length || body.length > MAX_BACKGROUND_BYTES)
    throw new Error('Изображение пустое или больше 20 МБ');
  const kind = imageKind(body);
  if (kind) return { body, kind };

  const directory = await mkdtemp(join(tmpdir(), 'vehicle-bg-'));
  const input = join(directory, 'source.bin');
  try {
    await writeFile(input, body);
    const probe = await run(tool('ffprobe'), [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=pix_fmt',
      '-of',
      'csv=p=0',
      input,
    ]);
    if (probe.code !== 0)
      throw new Error(
        'Не удалось прочитать изображение. Нужен JPEG, PNG, WebP, GIF, BMP, TIFF, AVIF или другой формат, который удаётся преобразовать',
      );
    const alpha = hasAlpha(probe.stdout);
    const output = join(directory, alpha ? 'converted.png' : 'converted.jpg');
    const converted = await run(tool('ffmpeg'), [
      '-y',
      '-i',
      input,
      '-frames:v',
      '1',
      '-update',
      '1',
      ...(alpha ? [] : ['-q:v', '3']),
      output,
    ]);
    if (converted.code !== 0)
      throw new Error('Не удалось преобразовать изображение в PNG или JPEG');
    const result = await readFile(output);
    const resultKind = imageKind(result);
    if (!resultKind || result.length > MAX_BACKGROUND_BYTES)
      throw new Error('После преобразования файл пустой или больше 20 МБ');
    return { body: result, kind: resultKind };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
