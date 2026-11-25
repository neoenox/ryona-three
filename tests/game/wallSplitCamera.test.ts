// Feel/WallSplitCamera.cs の移植のテスト。期待値は C# の定数・式から出した。
import { describe, expect, test } from 'vitest';
import {
  buildWallSplitShot, defaultWallSplitCameraSettings, PinOffset, PinOffsetHorizontal,
  WallSplitShot,
} from '../../src/game/feel/wallSplitCamera';
import { v3 } from '../../src/unity/math';

const her = v3(0, 0, 0);
const front = v3(0, 0, -1); // 彼女は壁（-Z）を向く
const captor = v3(0.6, 0, 0.8);
const assist = v3(-0.6, 0, 0.8);

describe('既定値', () => {
  test('Angle 6° / 距離 1.55m / 高さ 0.40 / 狙い 1.05 / 横 0.06', () => {
    expect(defaultWallSplitCameraSettings.angleDeg).toBe(6);
    expect(defaultWallSplitCameraSettings.distance).toBeCloseTo(1.55, 6);
    expect(defaultWallSplitCameraSettings.height).toBeCloseTo(0.40, 6);
    expect(defaultWallSplitCameraSettings.targetHeight).toBeCloseTo(1.05, 6);
    expect(defaultWallSplitCameraSettings.lateral).toBeCloseTo(0.06, 6);
    expect(PinOffset.y).toBeCloseTo(0.47, 6);
    expect(PinOffsetHorizontal).toBeCloseTo(2.8508, 4);
  });
});

describe('ショットの組み立て', () => {
  test('二人の胸を 15% ずつ混ぜた狙い（彼女 70%）', () => {
    const { target } = buildWallSplitShot(her, front, captor, assist);
    // right = up × front = (-1,0,0) なので横の寄せは符号が反転する
    expect(target.y).toBeCloseTo(1.05 * 0.70 + 1.02 * 0.30, 5);
    expect(Number.isFinite(target.x)).toBe(true);
  });

  test('二人の広がりが 1.6m を超えると距離が 0.35*(spread-1.6) だけ伸びる', () => {
    const near = buildWallSplitShot(her, front, v3(0.5, 0, 0.8), v3(-0.5, 0, 0.8));
    const far = buildWallSplitShot(her, front, v3(1.5, 0, 0.8), v3(-1.5, 0, 0.8));
    const nearDepth = Math.abs(near.position.z - near.target.z);
    const farDepth = Math.abs(far.position.z - far.target.z);
    expect(farDepth).toBeGreaterThan(nearDepth);
  });

  test('extraDistance で更に引く（3 人がかり）', () => {
    const a = buildWallSplitShot(her, front, captor, assist, {}, 0);
    const b = buildWallSplitShot(her, front, captor, assist, {}, 0.8);
    expect(b.position.distanceTo(b.target)).toBeGreaterThan(a.position.distanceTo(a.target));
  });

  test('Front は角度 0（彼女の正面）、Angle は斜め', () => {
    const frontShot = buildWallSplitShot(her, front, captor, assist, { mode: WallSplitShot.Front });
    const angleShot = buildWallSplitShot(her, front, captor, assist, { mode: WallSplitShot.Angle });
    expect(Math.abs(frontShot.position.x - frontShot.target.x)).toBeLessThan(
      Math.abs(angleShot.position.x - angleShot.target.x));
  });

  test('Hold は壁押さえつけの Mid + PinOffset（カットなし）', () => {
    const { position, target } = buildWallSplitShot(her, front, captor, assist, { mode: WallSplitShot.Hold });
    const herMid = her.clone().setY(1.02);
    const himMid = captor.clone().setY(1.02);
    const mid = herMid.lerp(himMid, 0.45);
    expect(target.distanceTo(mid)).toBeLessThan(1e-6);
    expect(position.distanceTo(mid.clone().add(PinOffset))).toBeLessThan(1e-6);
  });

  test('lateralShift で狙いを拘束役の側へ寄せる', () => {
    const a = buildWallSplitShot(her, front, captor, assist, {}, 0, 0);
    const b = buildWallSplitShot(her, front, captor, assist, {}, 0, 0.3);
    expect(a.target.distanceTo(b.target)).toBeGreaterThan(0.1);
  });
});
