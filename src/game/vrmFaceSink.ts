// PlayerFace の書き込み先（FaceSink）の three-vrm 実装。
//
// ・Expression（angry / sad / aa / ih / ou / oh / blink / surprised）は expressionManager.setValue で書く。
// ・Expression に割り当ての無いブレンドシェイプ（Fcl_EYE_Angry / Fcl_BRW_Angry / Fcl_BRW_Sorrow）はメッシュの morphTargetInfluences へ直接書く。
//   Unity の SetBlendShapeWeight は 0-100、three.js の influence は 0-1 なので 100 で割る。
//   Expression の書き込み（vrm.update）で上書きされないように、直接のシェイプは flush() で vrm.update() のあとに反映する。
import type * as THREE from 'three';
import type { FaceSink } from './playerFace';

/** three-vrm の VRM のうち、ここが使う部分。 */
export interface VrmFaceTarget {
  readonly scene: THREE.Object3D;
  readonly expressionManager?: { setValue(name: string, weight: number): void } | null;
}

interface MorphRef { mesh: THREE.Mesh; index: number }

const NAMES = { eyeAngry: 'Fcl_EYE_Angry', browAngry: 'Fcl_BRW_Angry', browSorrow: 'Fcl_BRW_Sorrow' } as const;

export class VrmFaceSink implements FaceSink {
  private eyeAngry: MorphRef[] = [];
  private browAngry: MorphRef[] = [];
  private browSorrow: MorphRef[] = [];
  private eyeAngryW = 0;
  private browAngryW = 0;
  private browSorrowW = 0;

  constructor(private readonly vrm: VrmFaceTarget) { this.scan(); }

  /** 直接書くブレンドシェイプを探す。VRM が後から差し込まれたときは呼び直す。 */
  scan(): void {
    this.eyeAngry = []; this.browAngry = []; this.browSorrow = [];
    this.vrm.scene.traverse(o => {
      const m = o as THREE.Mesh;
      const dict = m.morphTargetDictionary;
      if (!m.isMesh || !dict) return;
      const add = (name: string, list: MorphRef[]) => { const i = dict[name]; if (i !== undefined) list.push({ mesh: m, index: i }); };
      add(NAMES.eyeAngry, this.eyeAngry);
      add(NAMES.browAngry, this.browAngry);
      add(NAMES.browSorrow, this.browSorrow);
    });
  }

  get hasWorriedBrow(): boolean { return this.browSorrow.length > 0; }
  worriedBrow(): number { return this.browSorrowW; }

  setExpression(key: 'angry' | 'sad' | 'aa' | 'ih' | 'blink' | 'ou' | 'oh' | 'surprised', weight: number): void {
    this.vrm.expressionManager?.setValue(key, Math.min(1, Math.max(0, weight)));
  }
  setEyeAngry(weight: number): void { this.eyeAngryW = weight; }
  setBrowAngry(weight: number): void { this.browAngryW = weight; }
  setWorriedBrow(weight: number): void { this.browSorrowW = weight; }

  /** vrm.update() のあとに呼ぶ。直接のブレンドシェイプをメッシュへ反映する。 */
  flush(): void {
    const write = (list: MorphRef[], weight: number) => {
      const v = Math.min(1, Math.max(0, weight / 100));
      for (const r of list) { if (r.mesh.morphTargetInfluences) r.mesh.morphTargetInfluences[r.index] = v; }
    };
    write(this.eyeAngry, this.eyeAngryW);
    write(this.browAngry, this.browAngryW);
    write(this.browSorrow, this.browSorrowW);
  }
}
