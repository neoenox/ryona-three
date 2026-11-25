import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  measure, screenFaceSize, isInFrame, lensClearance, segmentHits, segmentHitsUnitCube, segmentToSegmentSqr,
  Shape, FaceRadius, GoodVisible, FacingLimit, type FaceCamera, type FaceHead, type BlockingFigure, type BodyProxy,
} from '../../src/game/feel/faceVisibility';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** +Z を向いたカメラ（右 +X、上 +Y）。 */
function camera(pos = v(0, 1.6, -3), fov = 60): FaceCamera {
  return {
    position: pos, right: v(1, 0, 0), up: v(0, 1, 0), fieldOfView: fov, nearClipPlane: 0.1,
    inverseTransformPoint: w => w.clone().sub(pos),
  };
}
/** 顔が +Z 側のカメラを向く頭。 */
const head = (facing = v(0, 0, -1)): FaceHead => ({ position: v(0, 1.5, 0), up: v(0, 1, 0), forward: facing });
const center = v(0, 1.56, -0.05);

function proxy(shape: Shape, pos: THREE.Vector3, scale = 1, active = true): BodyProxy {
  return {
    shape, active, lossyScale: v(scale, scale, scale),
    inverseTransformPoint: w => w.clone().sub(pos).divideScalar(scale),
  };
}
const figure = (proxies: BodyProxy[], extra: Partial<BlockingFigure> = {}): BlockingFigure =>
  ({ name: 'enemy', isActiveAndEnabled: true, proxies, ...extra });

describe('FaceVisibility.measure', () => {
  it('カメラか頭が無ければ全て 0', () => {
    expect(measure(null, head(), []).visible).toBe(0);
    expect(measure(camera(), null, []).readable).toBe(false);
  });

  it('遮るものが無く正面を向いていれば満点で読める', () => {
    const r = measure(camera(), head(), []);
    expect(r.visible).toBe(1);
    expect(r.inFrame).toBe(1);
    expect(r.unblocked).toBe(1);
    expect(r.blocker).toBeNull();
    expect(r.facingAngle).toBeLessThan(10);
    expect(r.readable).toBe(true);
  });

  it('カメラと顔の間の球が全点を隠し、遮蔽した敵の名前を返す', () => {
    const r = measure(camera(), head(), [figure([proxy(Shape.Sphere, v(0, 1.56, -1.5), 1)], { name: 'grab' })]);
    expect(r.unblocked).toBe(0);
    expect(r.visible).toBe(0);
    expect(r.blocker).toBe('grab');
    expect(r.readable).toBe(false);
  });

  it('顔の背後の敵は遮蔽に数えない', () => {
    const r = measure(camera(), head(), [figure([proxy(Shape.Sphere, v(0, 1.56, 2), 1)])]);
    expect(r.unblocked).toBe(1);
  });

  it('顔のすぐ手前 NearFaceSlack 以内の体（顔に当たる拳）は数えない', () => {
    const r = measure(camera(), head(), [figure([proxy(Shape.Sphere, v(0, 1.56, -0.05), 0.08)])]);
    expect(r.unblocked).toBe(1);
  });

  it('非アクティブな敵・パーツ・薄く透けた敵は遮蔽に数えない', () => {
    const blocker = proxy(Shape.Sphere, v(0, 1.56, -1.5), 1);
    expect(measure(camera(), head(), [figure([blocker], { isActiveAndEnabled: false })]).unblocked).toBe(1);
    expect(measure(camera(), head(), [figure([proxy(Shape.Sphere, v(0, 1.56, -1.5), 1, false)])]).unblocked).toBe(1);
    expect(measure(camera(), head(), [figure([blocker], { currentAlpha: 0.3 })]).unblocked).toBe(1);
    expect(measure(camera(), head(), [figure([blocker], { currentAlpha: 0.5 })]).unblocked).toBe(0);
  });

  it('小さな球が中心の点だけ隠すと可視率は 0.8', () => {
    // 顔中心 (0,1.56,-0.05) とカメラ (0,1.6,-3) を結ぶ線上だけを覆う、顔点間隔 0.07 より小さい球
    const r = measure(camera(), head(), [figure([proxy(Shape.Sphere, v(0, 1.5833, -1.5), 0.05)])]);
    expect(r.unblocked).toBeCloseTo(0.8, 5);
    expect(r.visible).toBeCloseTo(0.8, 5);
    expect(r.visible).toBeGreaterThanOrEqual(GoodVisible);
  });

  it('画面の外（横）へ外れた顔は inFrame 0', () => {
    const cam = camera(v(0, 1.6, -3), 20); // 狭い画角
    const h: FaceHead = { position: v(5, 1.5, 0), up: v(0, 1, 0), forward: v(0, 0, -1) };
    const r = measure(cam, h, []);
    expect(r.inFrame).toBe(0);
    expect(r.visible).toBe(0);
  });

  it('後ろを向いていると、映っていても読めない', () => {
    const r = measure(camera(), head(v(0, 0, 1)), []);
    expect(r.visible).toBe(1);
    expect(r.facingAngle).toBeGreaterThan(FacingLimit);
    expect(r.readable).toBe(false);
  });

  it('向きがちょうど限界の内側なら読める', () => {
    const a = 50 * Math.PI / 180;
    const r = measure(camera(v(0, 1.56, -3)), head(v(Math.sin(a), 0, -Math.cos(a))), []);
    expect(Math.abs(r.facingAngle - 50)).toBeLessThan(1);
    expect(r.readable).toBe(true);
  });
});

describe('FaceVisibility.isInFrame', () => {
  it('中央は入り、カメラの後ろ・近すぎる点は入らない', () => {
    const cam = camera(v(0, 0, 0));
    expect(isInFrame(cam, v(0, 0, 5))).toBe(true);
    expect(isInFrame(cam, v(0, 0, -5))).toBe(false);
    expect(isInFrame(cam, v(0, 0, 0.05))).toBe(false);
  });

  it('縦は tan(fov/2)、横はそれに 16:9 を掛けた幅で、余白 3% の内側だけ', () => {
    const cam = camera(v(0, 0, 0), 60);
    const half = 5 * Math.tan(30 * Math.PI / 180);
    const limit = 1 - 0.06;
    expect(isInFrame(cam, v(0, half * limit * 0.99, 5))).toBe(true);
    expect(isInFrame(cam, v(0, half * limit * 1.01, 5))).toBe(false);
    expect(isInFrame(cam, v(half * (16 / 9) * limit * 0.99, 0, 5))).toBe(true);
    expect(isInFrame(cam, v(half * (16 / 9) * limit * 1.01, 0, 5))).toBe(false);
  });
});

describe('FaceVisibility.screenFaceSize', () => {
  it('顔の直径 ÷ 画面の高さ', () => {
    const cam = camera(v(0, 1.56, -5.05), 60); // 顔中心まで奥行き 5
    const expected = (FaceRadius * 2) / (2 * 5 * Math.tan(30 * Math.PI / 180));
    expect(screenFaceSize(cam, head())).toBeCloseTo(expected, 6);
  });
  it('背後・無入力は 0', () => {
    expect(screenFaceSize(camera(v(0, 1.56, 5)), head())).toBe(0);
    expect(screenFaceSize(null, head())).toBe(0);
  });
  it('近いほど大きい', () => {
    expect(screenFaceSize(camera(v(0, 1.56, -1)), head())).toBeGreaterThan(screenFaceSize(camera(v(0, 1.56, -4)), head()));
  });
});

describe('FaceVisibility 形状との交差', () => {
  const id = (shape: Shape) => ({ shape, inverseTransformPoint: (w: THREE.Vector3) => w.clone() });

  it('球: 半径 0.5 をかすめる線分は当たり、外れる線分は当たらない', () => {
    expect(segmentHits(id(Shape.Sphere), v(-2, 0.49, 0), v(2, 0.49, 0))).toBe(true);
    expect(segmentHits(id(Shape.Sphere), v(-2, 0.51, 0), v(2, 0.51, 0))).toBe(false);
    // 線分が球の手前で終わる
    expect(segmentHits(id(Shape.Sphere), v(-2, 0, 0), v(-0.6, 0, 0))).toBe(false);
  });

  it('カプセル: Y 軸 ±0.5 + 半径 0.5 なので上端は y=1.0 まで', () => {
    expect(segmentHits(id(Shape.Capsule), v(-2, 0.99, 0), v(2, 0.99, 0))).toBe(true);
    expect(segmentHits(id(Shape.Capsule), v(-2, 1.01, 0), v(2, 1.01, 0))).toBe(false);
    expect(segmentHits(id(Shape.Capsule), v(-2, 0.4, 0.49), v(2, 0.4, 0.49))).toBe(true);
  });

  it('箱: 一辺 1。面をかすめる線分は当たり、角の外は外れる', () => {
    expect(segmentHitsUnitCube(v(-2, 0.49, 0.49), v(2, 0.49, 0.49))).toBe(true);
    expect(segmentHitsUnitCube(v(-2, 0.51, 0), v(2, 0.51, 0))).toBe(false);
    // 軸に平行で箱の外
    expect(segmentHitsUnitCube(v(0.6, -2, 0), v(0.6, 2, 0))).toBe(false);
    // 箱の中に完全に入る線分
    expect(segmentHitsUnitCube(v(-0.1, 0, 0), v(0.1, 0, 0))).toBe(true);
    // 箱の手前で止まる
    expect(segmentHitsUnitCube(v(-3, 0, 0), v(-0.6, 0, 0))).toBe(false);
  });

  it('スケールが軸ごとに違っても単位の形で判定する（細長い箱）', () => {
    const p: BodyProxy = {
      shape: Shape.Cube, active: true, lossyScale: v(4, 0.2, 1),
      inverseTransformPoint: w => new THREE.Vector3(w.x / 4, w.y / 0.2, w.z / 1),
    };
    expect(segmentHits(p, v(1.9, -1, 0), v(1.9, 1, 0))).toBe(true);
    expect(segmentHits(p, v(2.1, -1, 0), v(2.1, 1, 0))).toBe(false);
    expect(segmentHits(p, v(0, 0.11, -2), v(0, 0.11, 2))).toBe(false);
  });

  it('線分同士の最短距離の 2 乗', () => {
    expect(segmentToSegmentSqr(v(0, 0, 0), v(1, 0, 0), v(0, 1, 0), v(1, 1, 0))).toBeCloseTo(1, 6);
    expect(segmentToSegmentSqr(v(0, 0, 0), v(1, 0, 0), v(0.5, -1, 1), v(0.5, 1, 1))).toBeCloseTo(1, 6);
    // 退化（点どうし）
    expect(segmentToSegmentSqr(v(0, 0, 0), v(0, 0, 0), v(3, 4, 0), v(3, 4, 0))).toBeCloseTo(25, 6);
  });
});

describe('FaceVisibility.lensClearance', () => {
  it('敵が無ければ最大値', () => {
    expect(lensClearance(v(0, 0, 0), null)).toBe(Number.MAX_VALUE);
    expect(lensClearance(v(0, 0, 0), [])).toBe(Number.MAX_VALUE);
  });

  it('球: 中心距離 - 0.5 に最小スケールを掛ける', () => {
    expect(lensClearance(v(0, 0, -3), [figure([proxy(Shape.Sphere, v(0, 0, 0), 1)])])).toBeCloseTo(2.5, 6);
    expect(lensClearance(v(0, 0, -3), [figure([proxy(Shape.Sphere, v(0, 0, 0), 2)])])).toBeCloseTo((1.5 - 0.5) * 2 * 0.5 * 0 + (3 / 2 - 0.5) * 2, 6);
  });

  it('箱: 面までの距離。カプセル: 軸までの距離 - 半径', () => {
    expect(lensClearance(v(0, 0, -3), [figure([proxy(Shape.Cube, v(0, 0, 0), 1)])])).toBeCloseTo(2.5, 6);
    expect(lensClearance(v(2, 0, 0), [figure([proxy(Shape.Capsule, v(0, 0, 0), 1)])])).toBeCloseTo(1.5, 6);
    // 上端の半球の先
    expect(lensClearance(v(0, 3, 0), [figure([proxy(Shape.Capsule, v(0, 0, 0), 1)])])).toBeCloseTo(2, 6);
  });

  it('最も近いパーツを返し、非アクティブ・透けた敵は除く', () => {
    const near = proxy(Shape.Sphere, v(0, 0, -1), 1);
    const far = proxy(Shape.Sphere, v(0, 0, 5), 1);
    expect(lensClearance(v(0, 0, -3), [figure([far, near])])).toBeCloseTo(1.5, 6);
    expect(lensClearance(v(0, 0, -3), [figure([near], { isActiveAndEnabled: false }), figure([far])])).toBeCloseTo(7.5, 6);
    expect(lensClearance(v(0, 0, -3), [figure([near], { currentAlpha: 0.2 }), figure([far])])).toBeCloseTo(7.5, 6);
  });

  it('レンズが体の中に入ると負になる', () => {
    expect(lensClearance(v(0, 0, 0), [figure([proxy(Shape.Sphere, v(0, 0, 0), 1)])])).toBeCloseTo(-0.5, 6);
  });
});
