import { describe, it, expect } from 'vitest';
import { TitleGate, shouldShowTitle, bestTimeLabel, SkipFlags } from '../../src/game/titleGate';
import { PauseMenu, type PauseHost, type PauseInput } from '../../src/game/pauseMenu';
import { LaunchOptions } from '../../src/game/launchOptions';

describe('TitleGate', () => {
  it('-title が付いていて、スキップ用の引数が無いときだけ出す', () => {
    expect(shouldShowTitle(LaunchOptions.fromArgs([]))).toBe(false);
    expect(shouldShowTitle(LaunchOptions.fromArgs(['-title']))).toBe(true);
    for (const flag of SkipFlags) expect(shouldShowTitle(LaunchOptions.fromArgs(['-title', flag]))).toBe(false);
    // 接頭辞（-holdright=… も -hold… 系として扱う）
    expect(shouldShowTitle(LaunchOptions.fromArgs(['-title', '-holdmove=1']))).toBe(false);
  });

  it('ベストタイムの表示: 分:秒（秒は 2 桁・小数 1 桁）。0 以下は出さない', () => {
    expect(bestTimeLabel(83.4)).toBe('ベスト 1:23.4');
    expect(bestTimeLabel(65.04)).toBe('ベスト 1:05.0');
    expect(bestTimeLabel(9.96)).toBe('ベスト 0:10.0');
    expect(bestTimeLabel(0)).toBeNull();
    expect(bestTimeLabel(-3)).toBeNull();
  });

  it('生成で時間を止め、押されるまで待つ。押すと 0.3 秒でフェードして時間を戻す', () => {
    const time = { timeScale: 1 };
    const t = new TitleGate(time);
    expect(time.timeScale).toBe(0);
    t.update(1, false);
    expect(t.waiting).toBe(true);
    expect(t.alpha).toBe(1);
    t.update(0.15, true);
    expect(t.waiting).toBe(false);
    expect(t.alpha).toBeCloseTo(0.5, 6);
    expect(time.timeScale).toBe(0);
    t.update(0.15, false);
    expect(t.finished).toBe(true);
    expect(t.alpha).toBe(0);
    expect(time.timeScale).toBe(1);
    // 終わった後は何もしない
    t.update(1, true);
    expect(time.timeScale).toBe(1);
  });

  it('skip で即座に終わって時間が動く（自動テスト用）', () => {
    const time = { timeScale: 1 };
    const t = new TitleGate(time);
    t.skip();
    expect(t.finished).toBe(true);
    expect(time.timeScale).toBe(1);
  });

  it('-titleshot: 1 秒後に撮影を依頼し、2.2 秒後に押さなくても開始する（撮影は 1 回だけ）', () => {
    const time = { timeScale: 1 };
    const shots: string[] = [];
    const t = new TitleGate(time, 'a.png', p => shots.push(p));
    t.update(0.9, false);
    expect(shots).toEqual([]);
    t.update(0.2, false);
    expect(shots).toEqual(['a.png']);
    t.update(0.5, true); // 押しても撮影モードでは開始しない（1.6 秒）
    expect(t.waiting).toBe(true);
    t.update(0.7, false); // 2.3 秒
    expect(t.waiting).toBe(false);
    expect(shots).toHaveLength(1);
    t.update(0.4, false);
    expect(t.finished).toBe(true);
  });
});

function pauseSetup(opts: { title?: boolean; hitStop?: boolean; shot?: string } = {}) {
  const time = { timeScale: 1 };
  const sfx = { masterVolume: 0.4, steps: 0, playStep() { this.steps++; } };
  const camera = { mouseSensitivity: 2.2 };
  const calls: string[] = [];
  const state = { title: !!opts.title, hitStop: !!opts.hitStop };
  const host: PauseHost = {
    time, titleAlive: () => state.title, hitStopActive: () => state.hitStop, sfx, camera,
    restart: () => calls.push('restart'), quit: () => calls.push('quit'),
  };
  const shots: string[] = [];
  const menu = new PauseMenu(host, opts.shot ?? null, p => shots.push(p));
  const none: PauseInput = { toggle: false, left: false, right: false, up: false, down: false, restart: false, quit: false };
  return { menu, time, sfx, camera, calls, state, shots, none, press: (k: keyof PauseInput): PauseInput => ({ ...none, [k]: true }) };
}

describe('PauseMenu', () => {
  it('Esc で一時停止（時間 0）→ もう一度で再開（時間 1）', () => {
    const s = pauseSetup();
    s.menu.update(1, s.press('toggle'));
    expect(s.menu.isPaused).toBe(true);
    expect(s.menu.visible).toBe(true);
    expect(s.time.timeScale).toBe(0);
    s.menu.update(2, s.press('toggle'));
    expect(s.menu.isPaused).toBe(false);
    expect(s.time.timeScale).toBe(1);
  });

  it('ヒットストップが残っているなら、再開しても時間を 1 にしない', () => {
    const s = pauseSetup({ hitStop: true });
    s.menu.update(1, s.press('toggle'));
    s.menu.update(2, s.press('toggle'));
    expect(s.time.timeScale).toBe(0);
  });

  it('タイトル表示中は何も受け付けない', () => {
    const s = pauseSetup({ title: true });
    s.menu.update(1, s.press('toggle'));
    expect(s.menu.isPaused).toBe(false);
    expect(s.time.timeScale).toBe(1);
  });

  it('一時停止中だけ音量・感度・やり直し・終了が効く', () => {
    const s = pauseSetup();
    s.menu.update(1, s.press('left'));
    s.menu.update(1, s.press('restart'));
    s.menu.update(1, s.press('quit'));
    expect(s.sfx.masterVolume).toBe(0.4);
    expect(s.calls).toEqual([]);

    s.menu.update(2, s.press('toggle'));
    s.menu.update(3, s.press('left'));
    expect(s.sfx.masterVolume).toBeCloseTo(0.3, 6);
    expect(s.sfx.steps).toBe(1);
    expect(s.menu.volumeText).toBe('30 %');
    s.menu.update(4, s.press('up'));
    expect(s.camera.mouseSensitivity).toBeCloseTo(2.7, 6);
    expect(s.menu.sensitivityText).toBe('2.7');
    s.menu.update(5, s.press('restart'));
    expect(s.calls).toEqual(['restart']);
    expect(s.time.timeScale).toBe(1);
    s.menu.update(6, s.press('quit'));
    expect(s.calls).toEqual(['restart', 'quit']);
  });

  it('音量は 0..100%、感度は 0.5..8 に収まる', () => {
    const s = pauseSetup();
    s.menu.update(1, s.press('toggle'));
    for (let i = 0; i < 20; i++) s.menu.update(2, s.press('right'));
    expect(s.sfx.masterVolume).toBe(1);
    expect(s.menu.volumeText).toBe('100 %');
    for (let i = 0; i < 30; i++) s.menu.update(2, s.press('left'));
    expect(s.sfx.masterVolume).toBe(0);
    for (let i = 0; i < 30; i++) s.menu.update(2, s.press('up'));
    expect(s.camera.mouseSensitivity).toBe(8);
    for (let i = 0; i < 30; i++) s.menu.update(2, s.press('down'));
    expect(s.camera.mouseSensitivity).toBe(0.5);
  });

  it('-pauseshot: 2 秒後に自分で開いて撮り、0.4 秒後に閉じる', () => {
    const s = pauseSetup({ shot: 'p.png' });
    s.menu.update(1.9, s.none);
    expect(s.menu.isPaused).toBe(false);
    s.menu.update(2.0, s.none);
    expect(s.menu.isPaused).toBe(true);
    expect(s.shots).toEqual(['p.png']);
    s.menu.update(2.3, s.none);
    expect(s.menu.isPaused).toBe(true);
    s.menu.update(2.5, s.none);
    expect(s.menu.isPaused).toBe(false);
    expect(s.shots).toHaveLength(1);
  });

  it('音量・感度の対象が無くても既定の文言（40 % / 2.2）を出す', () => {
    const host: PauseHost = { time: { timeScale: 1 }, titleAlive: () => false, hitStopActive: () => false, sfx: null, camera: null, restart() {}, quit() {} };
    const m = new PauseMenu(host);
    m.pause();
    expect(m.volumeText).toBe('40 %');
    expect(m.sensitivityText).toBe('2.2');
    m.stepVolume(0.1);
    m.stepSensitivity(0.5);
    expect(m.volumeText).toBe('40 %');
  });
});
