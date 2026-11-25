import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { VrmCharacterSlot } from '../../src/game/vrmCharacterSlot';

describe('VrmCharacterSlot', () => {
  it('未完成のスロットは loaded=false で、パスは / から始まる', () => {
    const slot = new VrmCharacterSlot(new THREE.Scene());
    expect(slot.loaded).toBe(false);
    expect(slot.fullPath).toBe('/mio_v1.vrm');
  });

  it('ファイル名を変えられる（StreamingAssets 相当）', () => {
    const slot = new VrmCharacterSlot(new THREE.Scene(), { fileName: 'enemy_v1.vrm' });
    expect(slot.fullPath).toBe('/enemy_v1.vrm');
  });

  it('VRM が無いときは読み込みに失敗しても例外を投げない', async () => {
    const slot = new VrmCharacterSlot(new THREE.Scene(), { fileName: 'not_found_12345.vrm' });
    const result = await slot.load();
    expect(result).toBeNull();
    expect(slot.loaded).toBe(false);
  });

  it('dispose 後は読み込まない（読み込み中に破棄された場合と同じ）', async () => {
    const slot = new VrmCharacterSlot(new THREE.Scene());
    slot.dispose();
    expect(slot.loaded).toBe(false);
  });
});
