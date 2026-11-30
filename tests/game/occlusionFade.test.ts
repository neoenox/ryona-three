import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { OcclusionFade, needsCloseBodyFade, type FadeRenderer, type OcclusionInput } from '../../src/game/feel/occlusionFade';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function input(self: THREE.Vector3, o: Partial<OcclusionInput> = {}): OcclusionInput {
  const cam = v(0, 1.6, -4);
  return {
    playerPosition: v(0, 0, 0), selfPosition: self, cameraPosition: cam, cameraForward: v(0, 0, 1),
    // 縦画角 60° の透視。viewport は 0..1。
    project: w => {
      const l = w.clone().sub(cam);
      const t = Math.tan(30 * Math.PI / 180);
      return v(0.5 + l.x / (l.z * t * (16 / 9)) / 2, 0.5 + l.y / (l.z * t) / 2, l.z);
    },
    screenWidth: 1920, screenHeight: 1080,
    inMountShot: false, wallShot: false, splitShot: false, isWallCaptor: false, wallCaptorPosition: null, heldParticipant: false,
    ...o,
  };
}

function fakeRenderer(fadeable: boolean) {
  const log = { alpha: 1 as number, forceOff: false, enabled: true, restored: 0 };
  const r: FadeRenderer = {
    fadeable,
    restore: () => { log.restored++; log.alpha = 1; },
    setAlpha: a => { log.alpha = a; },
    setForceOff: off => { log.forceOff = off; },
    setEnabled: e => { log.enabled = e; },
  };
  return { r, log };
}

describe('OcclusionFade 判定', () => {
  it('彼女の真後ろ（カメラ寄り）に入った敵は遮蔽', () => {
    const f = new OcclusionFade();
    expect(f.isOccluding(input(v(0, 0, -2)))).toBe(true);
  });

  it('画面で大きく離れた敵は遮蔽ではない', () => {
    const f = new OcclusionFade();
    expect(f.isOccluding(input(v(6, 0, -1)))).toBe(false);
  });

  it('彼女より奥の敵は遮蔽ではない（理由 behind）', () => {
    const f = new OcclusionFade();
    expect(f.isOccluding(input(v(0, 0, 5)))).toBe(false);
    expect(f.debugWhy).toBe('behind');
  });

  it('彼女より奥でもカメラから 2.4m 未満なら体が画面を覆うので遮蔽', () => {
    expect(needsCloseBodyFade(2.0, 1.5)).toBe(true);
    expect(needsCloseBodyFade(2.4, 1.5)).toBe(false);
    expect(needsCloseBodyFade(1.0, 1.5)).toBe(false);
    const f = new OcclusionFade();
    // カメラ (0,1.6,-4) から彼女の胸まで約 4.1m。そこより奥でカメラから 2.4m 未満は成立しないので、距離関係だけ関数で確かめる。
    expect(f.isOccluding(input(v(0, 0, 0)))).toBe(false);
  });

  it('カメラのすぐ前（1.3m 未満）は無条件で遮蔽', () => {
    const f = new OcclusionFade();
    expect(f.isOccluding(input(v(0.5, 0.7, -3.2)))).toBe(true);
  });

  it('手前の塊: 3.6m 未満かつ比率 0.72 未満は、画面で離れていても遮蔽', () => {
    const f = new OcclusionFade();
    const i = input(v(2.0, 0.7, -2.5)); // 距離 2.5 / 彼女まで ≈ 4.04 → 比率 ≈ 0.62
    expect(f.isOccluding(i)).toBe(true);
    expect(f.debugWhy.startsWith('near')).toBe(true);
  });

  it('彼女までの距離が 0 に近ければ判定しない', () => {
    const f = new OcclusionFade();
    const i = input(v(0, 0, 0), { cameraPosition: v(0, 1.0, 0) });
    expect(f.isOccluding(i)).toBe(false);
    expect(f.debugWhy).toBe('nodist');
  });

  it('カメラの後ろ側へ投影される敵は遮蔽にしない', () => {
    const f = new OcclusionFade();
    const i = input(v(0, 0, -2), { project: () => v(0.5, 0.5, -1) });
    expect(f.isOccluding(i)).toBe(false);
  });

  it('壁ショットの手前判定: 拘束役と彼女の中点よりカメラ側にいれば true', () => {
    const f = new OcclusionFade();
    const base = { wallShot: true, wallCaptorPosition: v(0, 0, 1) };
    expect(f.inFrontOfWallShot(input(v(0, 0, -1), base))).toBe(true);   // 中点 z=0.5, 差 -1.5 < 0.45
    expect(f.inFrontOfWallShot(input(v(0, 0, 3), base))).toBe(false);
    expect(f.inFrontOfWallShot(input(v(0, 0, -1), { wallShot: true }))).toBe(false);
  });
});

describe('OcclusionFade update / apply', () => {
  it('遮蔽中は 0.10 秒かけて minAlpha(0.25) まで下がる', () => {
    const f = new OcclusionFade();
    const { r, log } = fakeRenderer(true);
    f.setRenderers([r]);
    const i = input(v(0, 0, -2));
    f.update(0.05, i);
    expect(f.currentAlpha).toBeCloseTo(0.5, 5);
    f.update(0.05, i);
    f.update(0.05, i);
    expect(f.currentAlpha).toBeCloseTo(0.25, 5);
    expect(log.alpha).toBeCloseTo(0.25, 5);
  });

  it('遮蔽が解けると元へ戻り、マテリアルを復元する', () => {
    const f = new OcclusionFade();
    const { r, log } = fakeRenderer(true);
    f.setRenderers([r]);
    for (let n = 0; n < 5; n++) f.update(0.05, input(v(0, 0, -2)));
    for (let n = 0; n < 5; n++) f.update(0.05, input(v(0, 0, 5)));
    expect(f.currentAlpha).toBe(1);
    expect(log.restored).toBe(1);
  });

  it('拘束役・殴打役（heldParticipant）と壁拘束中・馬乗りは近接フェードの対象外', () => {
    for (const o of [{ heldParticipant: true }, { wallShot: true, isWallCaptor: true }, { inMountShot: true }]) {
      const f = new OcclusionFade();
      f.update(0.05, input(v(0, 0, -2), o));
      expect(f.currentAlpha).toBe(1);
    }
  });

  it('顔を半分以上覆っている（faceOccluder）なら、拘束役・壁拘束中でも透かす', () => {
    for (const o of [{ heldParticipant: true }, { wallShot: true, isWallCaptor: true }]) {
      const f = new OcclusionFade();
      f.fadeSeconds = 0;
      f.update(0.016, input(v(0, 0, -2), { ...o, faceOccluder: true }));
      expect(f.currentAlpha).toBe(f.minAlpha);
    }
    // 馬乗りの攻撃役だけは従来どおり守る（拳と体が重なる画を消さない）。
    const f = new OcclusionFade();
    f.fadeSeconds = 0;
    f.update(0.016, input(v(0, 0, -2), { inMountShot: true, faceOccluder: true }));
    expect(f.currentAlpha).toBe(1);
  });

  it('壁ショットで手前に居る敵は即座に消える（alpha 0 → forceOff）', () => {
    const f = new OcclusionFade();
    const { r, log } = fakeRenderer(true);
    f.setRenderers([r]);
    f.update(0.016, input(v(0, 0, -1), { wallShot: true, wallCaptorPosition: v(0, 0, 1) }));
    expect(f.currentAlpha).toBe(0);
    expect(log.forceOff).toBe(true);
  });

  it('二人がかりの正面ショットの拘束役側（splitShot）は消さない', () => {
    const f = new OcclusionFade();
    f.update(0.016, input(v(0, 0, -1), { wallShot: true, splitShot: true, wallCaptorPosition: v(0, 0, 1) }));
    expect(f.currentAlpha).toBe(1);
  });

  it('馬乗りの攻撃役は即座に 1 のまま、fadeSeconds 0 なら即時に minAlpha', () => {
    const f = new OcclusionFade();
    f.fadeSeconds = 0;
    f.update(0.016, input(v(0, 0, -2)));
    expect(f.currentAlpha).toBe(0.25);
  });

  it('フェードできない描画（MToon）は alpha 0.55 を境に表示を切る', () => {
    const f = new OcclusionFade();
    const { r, log } = fakeRenderer(false);
    f.setRenderers([r]);
    f.apply(0.6);
    expect(log.enabled).toBe(true);
    f.apply(0.5);
    expect(log.enabled).toBe(false);
    f.apply(1);
    expect(log.enabled).toBe(true);
  });

  it('入力が無ければ何もしない。disable で元に戻す', () => {
    const f = new OcclusionFade();
    const { r, log } = fakeRenderer(true);
    f.setRenderers([r]);
    f.update(0.1, null);
    expect(f.currentAlpha).toBe(1);
    for (let n = 0; n < 5; n++) f.update(0.05, input(v(0, 0, -2)));
    expect(f.currentAlpha).toBeLessThan(1);
    f.disable();
    expect(f.currentAlpha).toBe(1);
    expect(log.restored).toBe(1);
  });
});
