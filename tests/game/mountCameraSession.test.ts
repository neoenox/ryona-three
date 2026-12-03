// 馬乗りのカメラが GameSession に繋がっていること（倒れて敵が跨る → 顔が読める画で固定 → 起き上がり／終了で解く）。
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { GameSession } from '../../src/game/gameSession';
import { LaunchOptions } from '../../src/game/launchOptions';
import { MountBeat } from '../../src/game/feel/groundMount';

vi.setConfig({ testTimeout: 60000 });
const DT = 1 / 60;

describe('GameSession: 馬乗りのカメラ', () => {
  it('倒れて敵に跨られると、顔が読める画を選んで固定し、馬乗りが終わると固定を解く', () => {
    const s = new GameSession({ enemyCount: 3, launch: new LaunchOptions([]), random: () => 0.5, fov: { get: () => 32, set: () => {} } });
    s.onRigReady = () => true;
    // このテストは馬乗りのカメラを見る。引き起こしの抽選（乱数 0.5 では引き起こしが選ばれる）は切る。
    // 以前は馬乗りと引き起こしが同じ敵に同時にかかっていて、この前提に頼っていた（排他にした）。
    s.haul.shouldHaul = () => false;
    // 仰向けに倒れた彼女（頭は +X 側、顔は上）。
    const head = () => ({ position: new THREE.Vector3(s.body.position.x + 0.8, 0.2, s.body.position.z), up: new THREE.Vector3(1, 0, 0), forward: new THREE.Vector3(0, 1, 0) });
    s.attachMountCamera({ head, hips: () => new THREE.Vector3(s.body.position.x, 0.2, s.body.position.z), figures: () => [] });
    const cam = s.mountCamera!;
    // 拳は頭の近く（描画側の骨が無いので距離を直接渡す）: 打撃が当たって 5 発で終わる。
    s.mountFistDistance = 0.1;
    s.stats.setGodMode(true);
    s.stats.forceDown({ seconds: 8, reason: 'flinch', forward: false } as never);
    // 敵を 1 体、彼女の近くへ（跨りに来る）。残りは遠くへ。
    s.enemies.forEach((e, i) => e.place(new THREE.Vector3(s.body.position.x + 1.6 + i * 40, 0, 0), -Math.PI / 2));

    let mounted = false, held = false;
    for (let i = 0; i < 60 * 8 && !(mounted && held); i++) {
      s.update(DT, {});
      if (s.mount.stage >= MountBeat.Mount) mounted = true;
      if (cam.isHolding) held = true;
    }
    expect(mounted).toBe(true);
    expect(held).toBe(true);
    // 固定した画で、顔が見えている
    expect(cam.mountFaceVisible).toBeGreaterThanOrEqual(0.6);
    expect(cam.mountFallback).toBe(false);

    // 馬乗りが終わる（5 発のあと敵が離れる）と、固定を解く
    for (let i = 0; i < 60 * 30 && s.mount.active; i++) s.update(DT, {});
    s.update(DT, {});
    expect(s.mount.active).toBe(false);
    expect(cam.isHolding).toBe(false);
    // 終わった直後に、離れた敵がその場でまた跨らない（RemountDelay 2.5 秒。実機のトレースで 0.02 秒後に再び跨っていた不具合の回帰）
    for (let i = 0; i < 60 * 2; i++) s.update(DT, {});
    expect(s.mount.active).toBe(false);
  });
});
