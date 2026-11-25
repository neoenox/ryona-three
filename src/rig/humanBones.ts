// UnityEngine.HumanBodyBones のうち姿勢が使うもの、と VRM 1.0 の人体ボーン名との対応。
import type * as THREE from 'three';
import { UTransform } from '../unity/transform';

export type HumanBodyBones =
  | 'Hips' | 'Spine' | 'Chest' | 'Neck' | 'Head'
  | `${'Left' | 'Right'}${'UpperArm' | 'LowerArm' | 'Hand' | 'UpperLeg' | 'LowerLeg' | 'Foot' | 'Toes'}`
  | `${'Left' | 'Right'}${'Thumb' | 'Index' | 'Middle' | 'Ring' | 'Little'}${'Proximal' | 'Intermediate' | 'Distal'}`;

/** ボーンの取得元（Unity の Animator.GetBoneTransform に当たる）。 */
export interface HumanBoneSource {
  get(id: HumanBodyBones): UTransform | null;
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Unity の人体ボーン → VRM 1.0 のボーン名。
 * 親指だけ名前が違う: Unity は Proximal / Intermediate / Distal、VRM 1.0 は Metacarpal / Proximal / Distal
 * （3 関節を同じ順に並べて対応させる。UniVRM も同じ対応で読み込む）。
 */
export function toVrmBoneName(id: HumanBodyBones): string {
  const m = /^(Left|Right)Thumb(Proximal|Intermediate|Distal)$/.exec(id);
  if (m) {
    const joint = { Proximal: 'Metacarpal', Intermediate: 'Proximal', Distal: 'Distal' }[m[2] as 'Proximal' | 'Intermediate' | 'Distal'];
    return `${lowerFirst(m[1])}Thumb${joint}`;
  }
  return lowerFirst(id);
}

/** three-vrm の正規化ボーン（初期姿勢が単位回転の骨格）から取る。getNode は VRM のボーン名で引く。 */
export function sourceFromVrmNodes(getNode: (vrmBoneName: string) => THREE.Object3D | null | undefined): HumanBoneSource {
  const cache = new Map<HumanBodyBones, UTransform | null>();
  return {
    get(id) {
      if (!cache.has(id)) cache.set(id, UTransform.of(getNode(toVrmBoneName(id)) ?? null));
      return cache.get(id) ?? null;
    },
  };
}
