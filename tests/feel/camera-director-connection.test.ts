// CameraDirector.update(unscaledDt) の結線テスト。
//
// spike の現状（HEAD 6b2408a）では GameSession が CameraDirector を生成する一方、
// 毎フレームの update() を呼んでいない。そのため死亡時の 1.25 引き / -0.85 見下ろしと
// deathFramingActive が動かない。
//
// CameraDirector.update 結線後に it へ戻す（lead が Phase 2 で切り替える）。
// skip のまま放置すると M1 の到達判定で「テストが通った」と誤読されるため、
// 有効化は結線コミットと同じ変更で行うこと。
import { describe, expect, it, vi } from 'vitest';
import { GameSession } from '../../src/game/gameSession';
import { LaunchOptions } from '../../src/game/launchOptions';

describe('CameraDirector.update の GameSession 結線', () => {
  // it.skip → it への切り替えは lead が Phase 2 で行う。
  it('死亡後 0.5 秒で deathFramingActive=true と pushDistance(1.0) / pushPivot(-1.3) が入る', () => {
    const s = new GameSession({ enemyCount: 3, launch: new LaunchOptions([]), random: () => 0.5 });
    const pushDistance = vi.spyOn(s.cameraDirector.rig!, 'pushDistance');
    const pushPivot = vi.spyOn(s.cameraDirector.rig!, 'pushPivot');

    s.stats.state.applyHpDamage(1000);
    for (let i = 0; i < 30; i++) {
      s.update(1 / 60, { unscaledDeltaTime: 1 / 60 });
    }

    expect(s.cameraDirector.rig!.deathFramingActive).toBe(true);
    expect(pushDistance).toHaveBeenCalled();
    expect(pushPivot).toHaveBeenCalled();
    const lastDistance = pushDistance.mock.calls.at(-1);
    const lastPivot = pushPivot.mock.calls.at(-1);
    // Unity の 1.25 / -0.85 は three.js 版では deathPullOverride / deathPivotOverride で詰めている（HUD 回避）。
    expect(lastDistance?.[0]).toBeCloseTo(1.0, 6);
    expect(lastPivot?.[0]).toBeCloseTo(-1.3, 6);
  });

  it('生存中は deathFramingActive が false のまま', () => {
    const s = new GameSession({ enemyCount: 3, launch: new LaunchOptions(['-godmode']), random: () => 0.5 });
    for (let i = 0; i < 30; i++) {
      s.update(1 / 60, { unscaledDeltaTime: 1 / 60 });
    }
    expect(s.cameraDirector.rig!.deathFramingActive).toBe(false);
  });
});

