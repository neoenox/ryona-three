// Feel/FootstepSfx.cs / HitFlash.cs の移植のテスト。
import { describe, expect, test } from 'vitest';
import { FootstepSfx } from '../../src/game/feel/footstepSfx';
import { buildVignetteAlpha, HitFlash } from '../../src/game/feel/hitFlash';

describe('FootstepSfx', () => {
  test('歩行の接地: 速いほど大きく、左右でピッチが違う', () => {
    const calls: { id: string; v: number; p: number }[] = [];
    const s = new FootstepSfx({ play: (id, v, p) => { calls.push({ id, v, p }); }, shake() {} });
    s.onFootstep(0, 4.5, true);
    s.onFootstep(1, 0.5, true);
    expect(calls[0].id).toBe('step');
    expect(calls[0].p).toBeCloseTo(1.03, 6);
    expect(calls[1].p).toBeCloseTo(0.97, 6);
    expect(calls[0].v).toBeGreaterThan(calls[1].v);
    // 死亡・ダウン中は鳴らさない
    s.onFootstep(0, 3, false);
    expect(calls.length).toBe(2);
  });

  test('着地音は同時に画面を揺らす（0.05*strength, 0.14 秒）', () => {
    const shakes: { a: number; d: number }[] = [];
    const s = new FootstepSfx({ play() {}, shake: (a, d) => { shakes.push({ a, d }); } });
    s.onBodyLanded(0.5);
    expect(shakes[0].a).toBeCloseTo(0.025, 6);
    expect(shakes[0].d).toBeCloseTo(0.14, 6);
    // 同じダウン中に 2 回呼んでも 1 度だけ
    s.onBodyLanded(1);
    expect(shakes.length).toBe(1);
  });

  test('着地通知が来なければ BodyDropDelay=1.6 秒で鳴る', () => {
    const calls: string[] = [];
    const s = new FootstepSfx({ play: id => { calls.push(id); }, shake() {} });
    s.update(1 / 60, true);
    expect(s.isPending).toBe(true);
    for (let i = 0; i < 100; i++) s.update(1 / 60, true);
    expect(calls).toEqual(['bodyDrop']);
    expect(s.hasLanded).toBe(true);
  });

  test('ダウンが終わると次のダウンでまた鳴る', () => {
    let count = 0;
    const s = new FootstepSfx({ play: () => { count++; }, shake() {} });
    s.update(1 / 60, true);
    for (let i = 0; i < 100; i++) s.update(1 / 60, true);
    expect(count).toBe(1);
    s.update(1 / 60, false);
    s.update(1 / 60, true);
    for (let i = 0; i < 100; i++) s.update(1 / 60, true);
    expect(count).toBe(2);
  });
});

describe('HitFlash', () => {
  test('ビネットは中央 55% が透明で、縁ほど濃い（四角い枠）', () => {
    const size = 128;
    const px = buildVignetteAlpha(size);
    expect(px.length).toBe(size * size);
    expect(px[(size / 2) * size + size / 2]).toBe(0);
    expect(px[0]).toBeGreaterThan(200);
    expect(px[(size / 4) * size + size / 2]).toBe(0); // 中央から 25% は透明
  });

  test('被弾で peak=0.40、0.40 秒で消える（2 乗の減衰）', () => {
    const f = new HitFlash();
    expect(f.tuning.hitAlpha).toBeCloseTo(0.40, 6);
    expect(f.tuning.fadeSeconds).toBeCloseTo(0.40, 6);
    f.onHitReceived();
    expect(f.isActive).toBe(true);
    f.update(0.20);
    const half = f.alpha;
    f.update(0.20);
    expect(f.alpha).toBe(0);
    // t=0.5 のとき alpha = peak * 0.25
    expect(half).toBeCloseTo(0.40 * 0.25, 5);
  });

  test('連打では濃い方を採用する（足し算しない）', () => {
    const f = new HitFlash();
    f.flashNow(0.9);
    f.update(0.1);
    const before = f.alpha;
    f.onHitReceived(); // 0.4 を要求
    expect(f.alpha).toBeGreaterThanOrEqual(before);
  });

  test('unscaled で進むのでヒットストップ中でも消える', () => {
    const f = new HitFlash();
    f.flashNow(1);
    f.update(1 / 60);
    expect(f.alpha).toBeLessThan(1);
  });
});
