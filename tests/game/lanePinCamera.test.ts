import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { LanePinCamera, KneeCamDistance, PinShotSharpness } from '../../src/game/feel/lanePinCamera';

function setup() {
  const calls: { kind: string; args: unknown[] }[] = [];
  const rig = {
    position: new THREE.Vector3(0, 1.5, -5),
    holdFocus: (...args: unknown[]) => { calls.push({ kind: 'hold', args }); },
    requestCinematicShot: (...args: unknown[]) => { calls.push({ kind: 'shot', args }); },
  };
  const cam = new LanePinCamera(rig as never);
  const input = (over: Partial<Parameters<LanePinCamera['update']>[1]> = {}) => ({
    herPos: new THREE.Vector3(0, 0, 0), herForward: new THREE.Vector3(1, 0, 0), himPos: new THREE.Vector3(0.7, 0, 0),
    kneePulse: 0, isPreparingHandOff: false, ...over,
  });
  return { cam, calls, input, rig };
}

describe('レーンの押さえつけのカメラ（PinHoldPose）', () => {
  test('膝が無いあいだは、彼女の正面へ 0.30m ずらした寄り（HoldFocus 0.46）を毎フレーム保つ', () => {
    const s = setup();
    s.cam.update(1 / 60, s.input());
    expect(s.calls[0].kind).toBe('hold');
    expect(s.calls[0].args[0]).toBeCloseTo(0.46, 6);
    expect(s.calls[0].args[2]).toBeCloseTo(0.30, 6);
  });

  test('彼女が逆向きなら、ずらす向きも逆になる', () => {
    const s = setup();
    s.cam.update(1 / 60, s.input({ herForward: new THREE.Vector3(-1, 0, 0) }));
    expect(s.calls[0].args[2]).toBeCloseTo(-0.30, 6);
  });

  test('膝が続くと、二人の中点を斜め前から見る固定ショットへ寄り、顔の高さ（1.42m）を注視点に入れる', () => {
    const s = setup();
    for (let i = 0; i < 30; i++) s.cam.update(1 / 60, s.input({ kneePulse: 1 }));
    const last = s.calls[s.calls.length - 1];
    expect(last.kind).toBe('shot');
    const target = last.args[1] as THREE.Vector3;
    // 腹（0.95）と顔（1.42）のあいだに注視点がある（顔が画から落ちない）
    expect(target.y).toBeGreaterThan(1.0);
    expect(target.y).toBeLessThan(1.42);
    expect(last.args[4]).toBe(PinShotSharpness);
  });

  test('膝が 1.2 秒止まると、通常の寄りへ戻る', () => {
    const s = setup();
    for (let i = 0; i < 30; i++) s.cam.update(1 / 60, s.input({ kneePulse: 1 }));
    for (let i = 0; i < 60 * 4; i++) s.cam.update(1 / 60, s.input({ kneePulse: 0 }));
    expect(s.calls[s.calls.length - 1].kind).toBe('hold');
  });

  test('引き渡しの準備中は、彼女を中心に置いた寄り（距離 0.50 へ）', () => {
    const s = setup();
    for (let i = 0; i < 60; i++) s.cam.update(1 / 60, s.input({ isPreparingHandOff: true }));
    const last = s.calls[s.calls.length - 1];
    expect(last.kind).toBe('hold');
    expect(last.args[0] as number).toBeGreaterThan(KneeCamDistance);
    expect(last.args[0] as number).toBeCloseTo(0.50, 2);
    expect(last.args[2]).toBeCloseTo(0, 2);
  });

  test('固定ショット中にカメラが反対側へ回っても、脇の側を入れ替えない', () => {
    const s = setup();
    for (let i = 0; i < 30; i++) s.cam.update(1 / 60, s.input({ kneePulse: 1 }));
    const before = s.calls[s.calls.length - 1].args[0] as THREE.Vector3;
    expect(before.z).toBeLessThan(0);
    // 演出の補間中にカメラが相手側へ回り込んだ状況を再現する
    s.rig.position.set(0, 1.5, 5);
    s.calls.length = 0;
    for (let i = 0; i < 5; i++) s.cam.update(1 / 60, s.input({ kneePulse: 1 }));
    const after = s.calls[s.calls.length - 1].args[0] as THREE.Vector3;
    expect(after.z).toBeLessThan(0);
    expect(after.distanceTo(before)).toBeLessThan(0.2);
  });
});
