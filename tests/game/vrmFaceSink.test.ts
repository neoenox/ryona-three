import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { VrmFaceSink } from '../../src/game/vrmFaceSink';
import { PlayerFace, FaceAnimState, type PlayerFaceEnv } from '../../src/game/playerFace';
import { HitResult, StaggerTier } from '../../src/core';

function faceMesh(names: string[]) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.morphTargetDictionary = Object.fromEntries(names.map((n, i) => [n, i]));
  mesh.morphTargetInfluences = names.map(() => 0);
  return mesh;
}
function setup(names = ['Fcl_EYE_Angry', 'Fcl_BRW_Angry', 'Fcl_BRW_Sorrow']) {
  const scene = new THREE.Group();
  const mesh = faceMesh(names);
  scene.add(mesh);
  const values: Record<string, number> = {};
  const vrm = { scene, expressionManager: { setValue: (n: string, w: number) => { values[n] = w; } } };
  return { sink: new VrmFaceSink(vrm), mesh, values, vrm };
}

describe('VrmFaceSink', () => {
  it('Expression は 0..1 に丸めて書く', () => {
    const { sink, values } = setup();
    sink.setExpression('angry', 1.4);
    sink.setExpression('sad', -0.2);
    sink.setExpression('ou', 0.3);
    expect(values).toEqual({ angry: 1, sad: 0, ou: 0.3 });
  });

  it('直接のシェイプは 0-100 を 0-1 にして flush で反映する（それまでは書かない）', () => {
    const { sink, mesh } = setup();
    sink.setEyeAngry(80);
    sink.setBrowAngry(35);
    sink.setWorriedBrow(65);
    expect(Array.from(mesh.morphTargetInfluences!)).toEqual([0, 0, 0]);
    sink.flush();
    expect(mesh.morphTargetInfluences![0]).toBeCloseTo(0.8, 6);
    expect(mesh.morphTargetInfluences![1]).toBeCloseTo(0.35, 6);
    expect(mesh.morphTargetInfluences![2]).toBeCloseTo(0.65, 6);
    sink.setEyeAngry(250);
    sink.flush();
    expect(mesh.morphTargetInfluences![0]).toBe(1);
  });

  it('困り眉のシェイプが無ければ hasWorriedBrow は false。現在の重みを返す', () => {
    const none = setup(['Other']);
    expect(none.sink.hasWorriedBrow).toBe(false);
    none.sink.setEyeAngry(50);
    none.sink.flush(); // 何も無くても落ちない
    const s = setup();
    expect(s.sink.hasWorriedBrow).toBe(true);
    s.sink.setWorriedBrow(72);
    expect(s.sink.worriedBrow()).toBe(72);
  });

  it('expressionManager が無くても落ちない。scan で後から見つけられる', () => {
    const scene = new THREE.Group();
    const sink = new VrmFaceSink({ scene, expressionManager: null });
    sink.setExpression('blink', 1);
    expect(sink.hasWorriedBrow).toBe(false);
    scene.add(faceMesh(['Fcl_BRW_Sorrow']));
    sink.scan();
    expect(sink.hasWorriedBrow).toBe(true);
  });

  it('PlayerFace から殴られると、目と眉の直接シェイプに力が入って flush で反映される', () => {
    const { sink, mesh, values } = setup();
    let now = 0;
    const env: PlayerFaceEnv = { now: () => now, random: () => 0.5, isDead: false, grapple: () => null, anim: () => ({ state: FaceAnimState.Other, stateTime: 0, stateDuration: 1, heldFacePunchImpulse: 0, heldFacePunchBrace: 0, heldComboDangle: 0, isHeldBellyPunch: false, isHeldFacePunch: false, heldBellyPunchFold: 0, heldBellyPunchAge: 0, heldBellyPunchFatigue: 0, heldBellyCaptorLift: 0, heldFacePunchFatigue: 0, dreadLook: 0, finisherHoistWeight: 0 }), mount: () => null };
    const face = new PlayerFace(env, sink);
    face.onHitReceived(new HitResult(10, StaggerTier.Large), { belly: false, attackerIsCaptor: false });
    for (let i = 0; i < 4; i++) { now += 0.05; face.update(0.05); }
    sink.flush();
    expect(values.blink).toBe(1);
    expect(mesh.morphTargetInfluences![0]).toBeCloseTo(0.8, 6);
    expect(mesh.morphTargetInfluences![1]).toBeCloseTo(0.7, 6);
  });
});
