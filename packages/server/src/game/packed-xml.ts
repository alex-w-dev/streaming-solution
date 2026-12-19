const PACKED_HEADER = 0x62a14e45;

export type XmlNode = {
  name: string;
  text: string;
  children: XmlNode[];
};

class PackedReader {
  constructor(readonly data: Buffer) {}
  offset = 0;

  seek(offset: number) {
    this.offset = offset;
  }

  tell() {
    return this.offset;
  }

  read(length: number) {
    const slice = this.data.subarray(this.offset, this.offset + length);
    this.offset += slice.length;
    return slice;
  }
}

function readDictionary(reader: PackedReader) {
  reader.seek(5);
  const dictionary: string[] = [];
  while (true) {
    const entry = readAsciiZ(reader);
    if (!entry) break;
    dictionary.push(entry);
  }
  return dictionary;
}

function readAsciiZ(reader: PackedReader) {
  const start = reader.tell();
  let end = start;
  while (end < reader.data.length && reader.data[end] !== 0) end += 1;
  const text = reader.data.subarray(start, end).toString('utf8');
  reader.seek(end + 1);
  return text;
}

function readDescriptor(reader: PackedReader) {
  const packed = reader.read(4).readUInt32LE(0);
  return {
    end: packed & 0x0fffffff,
    type: packed >>> 28,
  };
}

function readNumber(reader: PackedReader, length: number) {
  if (length === 0) return '0';
  const data = reader.read(length);
  if (length === 1) return String(data.readInt8(0));
  if (length === 2) return String(data.readUInt16LE(0));
  if (length === 4) return String(data.readInt32LE(0));
  if (length === 8) return String(data.readBigInt64LE(0));
  throw new Error('Некорректное число в XML клиента');
}

function readFloats(reader: PackedReader, length: number) {
  const count = Math.floor(length / 4);
  const values: string[] = [];
  for (let index = 0; index < count; index += 1) {
    values.push(String(reader.read(4).readFloatLE(0)));
  }
  return values.join(' ');
}

function readElement(
  reader: PackedReader,
  dictionary: string[],
  node: XmlNode,
) {
  const childCount = reader.read(2).readUInt16LE(0);
  const self = readDescriptor(reader);
  const children: Array<{ name: string; descriptor: { end: number; type: number } }> =
    [];
  for (let index = 0; index < childCount; index += 1) {
    const nameIndex = reader.read(2).readUInt16LE(0);
    children.push({
      name: dictionary[nameIndex] ?? `node${nameIndex}`,
      descriptor: readDescriptor(reader),
    });
  }
  let offset = readData(reader, dictionary, node, 0, self);
  for (const child of children) {
    const next: XmlNode = { name: child.name, text: '', children: [] };
    node.children.push(next);
    offset = readData(reader, dictionary, next, offset, child.descriptor);
  }
}

function readData(
  reader: PackedReader,
  dictionary: string[],
  node: XmlNode,
  offset: number,
  descriptor: { end: number; type: number },
) {
  const length = descriptor.end - offset;
  if (descriptor.type === 0) readElement(reader, dictionary, node);
  else if (descriptor.type === 1)
    node.text = length === 0 ? '' : reader.read(length).toString('utf8');
  else if (descriptor.type === 2) node.text = readNumber(reader, length);
  else if (descriptor.type === 3) node.text = readFloats(reader, length);
  else if (descriptor.type === 4)
    node.text =
      length === 0 ? '0' : reader.read(1).readUInt8(0) === 1 ? '1' : '0';
  else if (descriptor.type === 5)
    node.text = reader.read(length).toString('base64');
  else throw new Error(`Неизвестный тип XML клиента: ${descriptor.type}`);
  return descriptor.end;
}

export function unpackXml(data: Buffer): XmlNode {
  if (data.length >= 4 && data.readUInt32LE(0) === PACKED_HEADER) {
    const reader = new PackedReader(data);
    const dictionary = readDictionary(reader);
    const root: XmlNode = { name: 'root', text: '', children: [] };
    readElement(reader, dictionary, root);
    return root;
  }
  throw new Error('XML клиента не упакован');
}

export function child(node: XmlNode | null | undefined, name: string) {
  return node?.children.find((item) => item.name === name) ?? null;
}

export function children(node: XmlNode | null | undefined, name: string) {
  return node?.children.filter((item) => item.name === name) ?? [];
}

export function textOf(node: XmlNode | null | undefined) {
  return node?.text.trim() ?? '';
}
