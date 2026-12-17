import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface ImageSize {
  width: number;
  height: number;
}

export interface InteriorFrame {
  canvasUuid: string;
  sceneUuid: string;
  sceneItemId: number;
  alignment: number;
  positionX: number;
  positionY: number;
  rotation: number;
  scaleSignX: 1 | -1;
  scaleSignY: 1 | -1;
  width: number;
  height: number;
}

export interface SceneItemTransform {
  alignment?: number;
  positionX?: number;
  positionY?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  width?: number;
  height?: number;
  cropLeft?: number;
  cropRight?: number;
  cropTop?: number;
  cropBottom?: number;
}

export interface FittedTransform {
  alignment: number;
  positionX: number;
  positionY: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  cropLeft: number;
  cropRight: number;
  cropTop: number;
  cropBottom: number;
  boundsType: 'OBS_BOUNDS_NONE';
  boundsWidth: number;
  boundsHeight: number;
  cropToBounds: false;
}

const JPEG_SOF = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

export function imageSize(body: Buffer): ImageSize | null {
  if (
    body.length >= 24 &&
    body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  ) {
    const width = body.readUInt32BE(16);
    const height = body.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (body.length < 4 || body[0] !== 0xff || body[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 8 < body.length) {
    if (body[offset] !== 0xff) return null;
    const marker = body[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    const length = body.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > body.length) return null;
    if (JPEG_SOF.has(marker)) {
      const height = body.readUInt16BE(offset + 5);
      const width = body.readUInt16BE(offset + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += 2 + length;
  }
  return null;
}

export function imageSizeFile(path: string) {
  try {
    return imageSize(readFileSync(path));
  } catch {
    return null;
  }
}

function sign(value: number | undefined): 1 | -1 {
  return (value ?? 1) < 0 ? -1 : 1;
}

export function frameFromTransform(
  canvasUuid: string,
  sceneUuid: string,
  sceneItemId: number,
  transform: SceneItemTransform,
  defaultSize: ImageSize,
): InteriorFrame | null {
  const sourceWidth = transform.sourceWidth ?? 0;
  const sourceHeight = transform.sourceHeight ?? 0;
  const sameDefault =
    sourceWidth === defaultSize.width && sourceHeight === defaultSize.height;
  const width = sameDefault
    ? Math.abs(transform.width ?? 0)
    : Math.abs(transform.scaleX ?? 0) * defaultSize.width;
  const height = sameDefault
    ? Math.abs(transform.height ?? 0)
    : Math.abs(transform.scaleY ?? 0) * defaultSize.height;
  if (!(width > 0) || !(height > 0)) return null;
  return {
    canvasUuid,
    sceneUuid,
    sceneItemId,
    alignment: transform.alignment ?? 5,
    positionX: transform.positionX ?? 0,
    positionY: transform.positionY ?? 0,
    rotation: transform.rotation ?? 0,
    scaleSignX: sign(transform.scaleX),
    scaleSignY: sign(transform.scaleY),
    width,
    height,
  };
}

export function fitTransform(
  frame: InteriorFrame,
  sourceWidth: number,
  sourceHeight: number,
): FittedTransform {
  const frameAspect = frame.width / frame.height;
  const sourceAspect = sourceWidth / sourceHeight;
  if (Math.abs(sourceAspect / frameAspect - 1) < 0.01) {
    return {
      alignment: frame.alignment,
      positionX: frame.positionX,
      positionY: frame.positionY,
      rotation: frame.rotation,
      scaleX: frame.scaleSignX * (frame.width / sourceWidth),
      scaleY: frame.scaleSignY * (frame.height / sourceHeight),
      cropLeft: 0,
      cropRight: 0,
      cropTop: 0,
      cropBottom: 0,
      boundsType: 'OBS_BOUNDS_NONE',
      boundsWidth: 0,
      boundsHeight: 0,
      cropToBounds: false,
    };
  }
  const scale = Math.max(frame.width / sourceWidth, frame.height / sourceHeight);
  const visibleWidth = frame.width / scale;
  const visibleHeight = frame.height / scale;
  let cropLeft = Math.max(0, Math.round((sourceWidth - visibleWidth) / 2));
  let cropRight = Math.max(0, Math.round(sourceWidth - visibleWidth - cropLeft));
  let cropTop = Math.max(0, Math.round((sourceHeight - visibleHeight) / 2));
  let cropBottom = Math.max(
    0,
    Math.round(sourceHeight - visibleHeight - cropTop),
  );
  if (cropLeft + cropRight >= sourceWidth) {
    cropLeft = 0;
    cropRight = 0;
  }
  if (cropTop + cropBottom >= sourceHeight) {
    cropTop = 0;
    cropBottom = 0;
  }
  const croppedWidth = sourceWidth - cropLeft - cropRight;
  const croppedHeight = sourceHeight - cropTop - cropBottom;
  return {
    alignment: frame.alignment,
    positionX: frame.positionX,
    positionY: frame.positionY,
    rotation: frame.rotation,
    scaleX: frame.scaleSignX * (frame.width / croppedWidth),
    scaleY: frame.scaleSignY * (frame.height / croppedHeight),
    cropLeft,
    cropRight,
    cropTop,
    cropBottom,
    boundsType: 'OBS_BOUNDS_NONE',
    boundsWidth: 0,
    boundsHeight: 0,
    cropToBounds: false,
  };
}

export function sameImageSize(
  transform: SceneItemTransform,
  size: ImageSize | null,
) {
  return Boolean(
    size &&
      transform.sourceWidth === size.width &&
      transform.sourceHeight === size.height,
  );
}

export function sameFile(left: string, right: string) {
  const normalize = (value: string) =>
    resolve(value).replaceAll('/', '\\').toLowerCase();
  return normalize(left) === normalize(right);
}

export function alreadyFitted(
  transform: SceneItemTransform,
  fitted: FittedTransform,
  size: ImageSize,
) {
  const close = (left?: number, right?: number) =>
    Math.abs((left ?? 0) - (right ?? 0)) < 0.001;
  return (
    sameImageSize(transform, size) &&
    (transform.cropLeft ?? 0) === fitted.cropLeft &&
    (transform.cropRight ?? 0) === fitted.cropRight &&
    (transform.cropTop ?? 0) === fitted.cropTop &&
    (transform.cropBottom ?? 0) === fitted.cropBottom &&
    close(transform.scaleX, fitted.scaleX) &&
    close(transform.scaleY, fitted.scaleY)
  );
}
