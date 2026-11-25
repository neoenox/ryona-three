// InputReader（入力の薄いラッパ）の移植のテスト。キーボード・マウス・ゲームパッド・自動検証用の強制入力。期待値は InputReader.cs から出した。
import { describe, expect, test } from 'vitest';
import { GamepadLike, InputEventTarget, InputReader } from '../../src/game/inputReader';
import { LaunchOptions } from '../../src/game/launchOptions';

class Target implements InputEventTarget {
  private map = new Map<string, ((e: any) => void)[]>();
  addEventListener(type: string, l: (e: any) => void) { this.map.set(type, [...(this.map.get(type) ?? []), l]); }
  removeEventListener(type: string, l: (e: any) => void) { this.map.set(type, (this.map.get(type) ?? []).filter(x => x !== l)); }
  fire(type: string, e: Record<string, unknown> = {}) { for (const l of this.map.get(type) ?? []) l(e); }
  count(type: string) { return (this.map.get(type) ?? []).length; }
}

const pad = (axes: number[] = [0, 0, 0, 0], pressed: number[] = []): GamepadLike => ({
  axes, buttons: Array.from({ length: 12 }, (_, i) => ({ pressed: pressed.includes(i) })),
});

function make(opts: { args?: string[]; pad?: () => GamepadLike | null; now?: () => number } = {}) {
  const target = new Target();
  const log: string[] = [];
  const r = new InputReader({
    launch: new LaunchOptions(opts.args ?? []), target, gamepads: () => [opts.pad?.() ?? null], now: opts.now, log: m => log.push(m),
  });
  const frame = (fn?: () => void, dt = 0) => { r.beginFrame(dt); fn?.(); r.endFrame(); };
  return { r, target, log, frame };
}

describe('キーボード', () => {
  test('J / K / L は押された瞬間だけ 1 フレーム true。押しっぱなしでは繰り返さない', () => {
    const { r, target } = make();
    r.beginFrame();
    target.fire('keydown', { code: 'KeyJ' });
    expect(r.lightPressed()).toBe(true);
    expect(r.heavyPressed()).toBe(false);
    r.endFrame();
    r.beginFrame();
    target.fire('keydown', { code: 'KeyJ' }); // キーリピート
    expect(r.lightPressed()).toBe(false);
    r.endFrame();
    target.fire('keyup', { code: 'KeyJ' });
    target.fire('keydown', { code: 'KeyK' });
    expect(r.heavyPressed()).toBe(true);
    target.fire('keydown', { code: 'KeyL' });
    expect(r.breakPressed()).toBe(true);
  });

  test('R / G / P / Space は押された瞬間。レバガチャは攻撃キーとスペースのどれでも 1 回', () => {
    const { r, target } = make();
    for (const [code, fn] of [['KeyR', () => r.restartPressed()], ['KeyG', () => r.godPressed()], ['KeyP', () => r.pinTestPressed()]] as const) {
      r.beginFrame();
      expect(fn()).toBe(false);
      target.fire('keydown', { code });
      expect(fn()).toBe(true);
      r.endFrame();
      target.fire('keyup', { code });
    }
    r.beginFrame();
    target.fire('keydown', { code: 'Space' });
    expect(r.strugglePressed()).toBe(true);
    r.endFrame();
    r.beginFrame();
    expect(r.strugglePressed()).toBe(false);
    target.fire('keydown', { code: 'KeyD' }); // 移動キーは数えない
    expect(r.strugglePressed()).toBe(false);
  });

  test('移動: WASD / 矢印。斜めは長さ 1 に丸める。離すと 0', () => {
    const { r, target } = make();
    expect(r.move()).toEqual({ x: 0, y: 0 });
    target.fire('keydown', { code: 'KeyD' });
    expect(r.move()).toEqual({ x: 1, y: 0 });
    target.fire('keydown', { code: 'ArrowLeft' }); // 左右が打ち消す
    expect(r.move()).toEqual({ x: 0, y: 0 });
    target.fire('keyup', { code: 'ArrowLeft' });
    target.fire('keydown', { code: 'KeyW' });
    const m = r.move();
    expect(Math.hypot(m.x, m.y)).toBeCloseTo(1, 6);
    expect(m.x).toBeGreaterThan(0);
    expect(m.y).toBeGreaterThan(0);
    target.fire('keyup', { code: 'KeyD' });
    target.fire('keyup', { code: 'KeyW' });
    expect(r.move()).toEqual({ x: 0, y: 0 });
  });

  test('ウィンドウを離れる（blur）と、押しっぱなしを全部離す。detach で購読を外す', () => {
    const { r, target } = make();
    target.fire('keydown', { code: 'KeyD' });
    target.fire('blur');
    expect(r.move()).toEqual({ x: 0, y: 0 });
    expect(target.count('keydown')).toBe(1);
    r.detach();
    expect(target.count('keydown')).toBe(0);
    target.fire('keydown', { code: 'KeyJ' });
    expect(r.lightPressed()).toBe(false);
  });
});

describe('マウス', () => {
  test('移動量はフレームの間に積み、endFrame で捨てる。ホイールは上が正（ブラウザの deltaY は反転）', () => {
    const { r, target } = make();
    target.fire('mousemove', { movementX: 3, movementY: -2 });
    target.fire('mousemove', { movementX: 4, movementY: 1 });
    target.fire('wheel', { deltaY: -100 });
    expect(r.lookDelta()).toEqual({ x: 7, y: -1 });
    expect(r.scrollDelta()).toBe(100);
    r.endFrame();
    expect(r.lookDelta()).toEqual({ x: 0, y: 0 });
    expect(r.scrollDelta()).toBe(0);
  });
});

describe('ゲームパッド', () => {
  test('左スティック: 遊び（0.2）を切って足す。上は +y（ブラウザの軸は下が正）。キーボードと足しても長さ 1', () => {
    let g: GamepadLike | null = pad([0.1, 0.1, 0, 0]);
    const { r, target } = make({ pad: () => g });
    expect(r.move()).toEqual({ x: 0, y: 0 }); // 遊びの内側
    g = pad([0.6, -0.8, 0, 0]);
    expect(r.move().x).toBeCloseTo(0.6, 6);
    expect(r.move().y).toBeCloseTo(0.8, 6);
    target.fire('keydown', { code: 'KeyD' });
    const m = r.move();
    expect(Math.hypot(m.x, m.y)).toBeCloseTo(1, 6);
  });

  test('ボタン: A = 弱 / X = 強 / Y = 崩し / スタート = リスタート。押された瞬間だけ', () => {
    let g: GamepadLike | null = pad();
    const { r } = make({ pad: () => g });
    r.beginFrame();
    expect(r.lightPressed()).toBe(false);
    r.endFrame();
    g = pad([0, 0, 0, 0], [0]);
    r.beginFrame();
    expect(r.lightPressed()).toBe(true);
    r.endFrame();
    r.beginFrame(); // 押しっぱなし
    expect(r.lightPressed()).toBe(false);
    r.endFrame();
    g = pad([0, 0, 0, 0], [2]);
    r.beginFrame(); expect(r.heavyPressed()).toBe(true); r.endFrame();
    g = pad([0, 0, 0, 0], [3]);
    r.beginFrame(); expect(r.breakPressed()).toBe(true); r.endFrame();
    g = pad([0, 0, 0, 0], [9]);
    r.beginFrame(); expect(r.restartPressed()).toBe(true); r.endFrame();
  });

  test('右スティックはマウスと同じ桁になるよう 12 倍して足す（遊びの内側は 0）', () => {
    let g: GamepadLike | null = pad([0, 0, 0.1, 0.1]);
    const { r, target } = make({ pad: () => g });
    expect(r.lookDelta()).toEqual({ x: 0, y: 0 });
    g = pad([0, 0, 0.5, -0.5]);
    target.fire('mousemove', { movementX: 2, movementY: 0 });
    const d = r.lookDelta();
    expect(d.x).toBeCloseTo(2 + 6, 6);
    expect(d.y).toBeCloseTo(-6, 6);
  });

  test('パッドが無くても動く', () => {
    const { r } = make({ pad: () => null });
    r.beginFrame();
    expect(r.move()).toEqual({ x: 0, y: 0 });
    expect(r.lightPressed()).toBe(false);
  });
});

describe('自動検証用の強制入力（起動引数）', () => {
  test('-holdmove は前へ、-holdright は右へ歩き続ける', () => {
    expect(make({ args: ['-holdmove'] }).r.move()).toEqual({ x: 0, y: 1 });
    expect(make({ args: ['-holdright'] }).r.move()).toEqual({ x: 1, y: 0 });
    expect(make({ args: ['-leftpunch'] }).r.forceLeftPunch).toBe(true);
  });

  test('-holdattack: 1.2 秒で最初の予約 → 弱 → 強 → 崩し の順に、一致した種類だけが消費する。予約は保持される', () => {
    const { r, log } = make({ args: ['-holdattack'] });
    r.beginFrame(1.0);
    expect(r.lightPressed()).toBe(false);
    r.beginFrame(0.3);
    expect(r.heavyPressed()).toBe(false); // 今は弱の番
    expect(r.lightPressed()).toBe(true);
    expect(r.lightPressed()).toBe(false); // 消費済み
    r.beginFrame(1.7); // 間隔 1.6 秒
    expect(r.lightPressed()).toBe(false); // 次は強
    expect(r.heavyPressed()).toBe(true);
    r.beginFrame(1.7);
    expect(r.breakPressed()).toBe(true);
    r.beginFrame(1.7);
    expect(r.lightPressed()).toBe(true); // 3 つで一巡
    expect(log.some(l => l.includes('auto attack'))).toBe(true);
  });

  test('-holdlight は弱だけを押し続ける。-attackinterval で間隔を変えられる（0.05 以下は無視）', () => {
    const { r } = make({ args: ['-holdlight', '-attackinterval=0.5'] });
    r.beginFrame(1.2);
    expect(r.lightPressed()).toBe(true);
    r.beginFrame(0.5);
    expect(r.lightPressed()).toBe(true);
    expect(r.heavyPressed()).toBe(false);
    const slow = make({ args: ['-holdlight', '-attackinterval=0.01'] }).r;
    slow.beginFrame(1.2);
    slow.lightPressed();
    slow.beginFrame(0.5);
    expect(slow.lightPressed()).toBe(false); // 既定の 1.6 秒のまま
  });

  test('-holdmash は 0.11 秒ごとにレバガチャを 1 回押す（1 秒に約 9 回）', () => {
    let t = 0;
    const { r } = make({ args: ['-holdmash'], now: () => t });
    let count = 0;
    for (t = 0; t < 1.0; t += 0.01) if (r.strugglePressed()) count++;
    expect(count).toBeGreaterThanOrEqual(9);
    expect(count).toBeLessThanOrEqual(10);
  });

  test('強制入力が無ければ自動では何も押さない', () => {
    const { r } = make();
    r.beginFrame(10);
    expect(r.lightPressed()).toBe(false);
    expect(r.strugglePressed()).toBe(false);
  });
});
