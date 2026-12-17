import { open } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

const EOCD = 0x06054b50;
const ZIP64_EOCD = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function readAt(
  handle: Awaited<ReturnType<typeof open>>,
  position: number,
  length: number,
) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

function findSignature(buffer: Buffer, signature: number) {
  for (let index = buffer.length - 22; index >= 0; index -= 1) {
    if (buffer.readUInt32LE(index) === signature) return index;
  }
  return -1;
}

async function centralDirectory(handle: Awaited<ReturnType<typeof open>>, size: number) {
  const tailSize = Math.min(size, 22 + 0xffff);
  const tail = await readAt(handle, size - tailSize, tailSize);
  const eocd = findSignature(tail, EOCD);
  if (eocd < 0) throw new Error('Пакет игры не похож на ZIP');
  let entries = tail.readUInt16LE(eocd + 10);
  let directorySize = tail.readUInt32LE(eocd + 12);
  let directoryOffset = tail.readUInt32LE(eocd + 16);
  if (
    entries === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff
  ) {
    const locatorAt = size - tailSize + eocd - 20;
    if (locatorAt < 0) throw new Error('В пакете игры нет ZIP64');
    const locator = await readAt(handle, locatorAt, 20);
    if (locator.readUInt32LE(0) !== ZIP64_LOCATOR)
      throw new Error('В пакете игры нет ZIP64');
    const zip64Offset = Number(locator.readBigUInt64LE(8));
    const zip64 = await readAt(handle, zip64Offset, 56);
    if (zip64.readUInt32LE(0) !== ZIP64_EOCD)
      throw new Error('Повреждён ZIP64 пакета игры');
    entries = Number(zip64.readBigUInt64LE(32));
    directorySize = Number(zip64.readBigUInt64LE(40));
    directoryOffset = Number(zip64.readBigUInt64LE(48));
  }
  return {
    entries,
    directory: await readAt(handle, directoryOffset, directorySize),
  };
}

export async function readZipEntry(filePath: string, entryName: string) {
  const handle = await open(filePath, 'r');
  try {
    const size = (await handle.stat()).size;
    const { entries, directory } = await centralDirectory(handle, size);
    let offset = 0;
    const wanted = entryName.replaceAll('\\', '/');
    for (let index = 0; index < entries; index += 1) {
      if (directory.readUInt32LE(offset) !== CENTRAL) break;
      const method = directory.readUInt16LE(offset + 10);
      const compressed = directory.readUInt32LE(offset + 20);
      const uncompressed = directory.readUInt32LE(offset + 24);
      const nameLength = directory.readUInt16LE(offset + 28);
      const extraLength = directory.readUInt16LE(offset + 30);
      const commentLength = directory.readUInt16LE(offset + 32);
      const localOffset = directory.readUInt32LE(offset + 42);
      const name = directory
        .subarray(offset + 46, offset + 46 + nameLength)
        .toString('utf8')
        .replaceAll('\\', '/');
      offset += 46 + nameLength + extraLength + commentLength;
      if (name !== wanted) continue;
      const local = await readAt(handle, localOffset, 30);
      if (local.readUInt32LE(0) !== LOCAL) return null;
      const localName = local.readUInt16LE(26);
      const localExtra = local.readUInt16LE(28);
      const data = await readAt(
        handle,
        localOffset + 30 + localName + localExtra,
        compressed,
      );
      if (method === 0) return data.subarray(0, uncompressed || data.length);
      if (method === 8) return inflateRawSync(data);
      return null;
    }
    return null;
  } finally {
    await handle.close();
  }
}
