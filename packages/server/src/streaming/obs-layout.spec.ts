import {
  alreadyFitted,
  fitTransform,
  frameFromTransform,
  imageSize,
  sameFile,
} from './obs-layout';

const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000004e200000271',
  'hex',
);

describe('obs interior layout', () => {
  it('reads png dimensions', () => {
    expect(imageSize(png)).toEqual({ width: 1250, height: 625 });
  });

  it('rebuilds the default frame from the scale kept for a larger image', () => {
    const frame = frameFromTransform(
      'main',
      'gaming',
      14,
      {
        alignment: 5,
        positionX: 416,
        positionY: 394,
        rotation: 0,
        scaleX: -0.34294870495796204,
        scaleY: 0.3425814211368561,
        sourceWidth: 2478,
        sourceHeight: 1252,
        width: -849.826904296875,
        height: 428.91192626953125,
      },
      { width: 1248, height: 829 },
    );
    expect(frame?.width).toBeCloseTo(428, 4);
    expect(frame?.height).toBeCloseTo(284, 4);
    expect(frame?.scaleSignX).toBe(-1);
  });

  it('covers the original frame and keeps the mirror', () => {
    const fitted = fitTransform(
      {
        canvasUuid: 'main',
        sceneUuid: 'gaming',
        sceneItemId: 14,
        alignment: 5,
        positionX: 416,
        positionY: 394,
        rotation: 0,
        scaleSignX: -1,
        scaleSignY: 1,
        width: 428,
        height: 284,
      },
      2478,
      1252,
    );
    const croppedWidth = 2478 - fitted.cropLeft - fitted.cropRight;
    const croppedHeight = 1252 - fitted.cropTop - fitted.cropBottom;
    expect(fitted.scaleX).toBeLessThan(0);
    expect(Math.abs(fitted.scaleX) * croppedWidth).toBeCloseTo(428, 5);
    expect(fitted.scaleY * croppedHeight).toBeCloseTo(284, 5);
    expect(fitted.cropLeft + fitted.cropRight).toBeGreaterThan(0);
    expect(fitted.positionX).toBe(416);
    expect(fitted.positionY).toBe(394);
  });

  it('restores the default image without cropping', () => {
    const fitted = fitTransform(
      {
        canvasUuid: 'main',
        sceneUuid: 'gaming',
        sceneItemId: 14,
        alignment: 5,
        positionX: 416,
        positionY: 394,
        rotation: 0,
        scaleSignX: -1,
        scaleSignY: 1,
        width: 428,
        height: 284,
      },
      1248,
      829,
    );
    expect(fitted.cropLeft).toBe(0);
    expect(fitted.cropRight).toBe(0);
    expect(fitted.cropTop).toBe(0);
    expect(fitted.cropBottom).toBe(0);
    expect(fitted.scaleX).toBeCloseTo(-428 / 1248, 5);
    expect(fitted.scaleY).toBeCloseTo(284 / 829, 5);
    expect(
      alreadyFitted(
        {
          sourceWidth: 1248,
          sourceHeight: 829,
          scaleX: fitted.scaleX,
          scaleY: fitted.scaleY,
          cropLeft: 0,
          cropRight: 0,
          cropTop: 0,
          cropBottom: 0,
        },
        fitted,
        { width: 1248, height: 829 },
      ),
    ).toBe(true);
  });

  it('treats slash variants of the same background path as one file', () => {
    expect(
      sameFile(
        'D:/code/streaming-solution/default-interior.jpeg',
        'D:\\code\\streaming-solution\\default-interior.jpeg',
      ),
    ).toBe(true);
  });
});
