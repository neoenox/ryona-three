// Unity の PlayerFace.cs の配合を移したもの。

export const CHANNELS = [
  'blink', 'angry', 'sad', 'aa', 'ih', 'surprised',
  'Fcl_EYE_Angry', 'Fcl_BRW_Angry', 'Fcl_BRW_Sorrow',
] as const;
export type Channel = typeof CHANNELS[number];
export type FaceWeights = Record<Channel, number>;

export type FaceMode = 'neutral' | 'blink' | 'facePain' | 'bellyPain' | 'surprised' | 'direct' | 'manual';

export const FACE_MODES: { key: string; id: Exclude<FaceMode, 'manual'>; label: string }[] = [
  { key: '1', id: 'neutral', label: '通常' },
  { key: '2', id: 'blink', label: '目を閉じる' },
  { key: '3', id: 'facePain', label: '苦悶(顔)' },
  { key: '4', id: 'bellyPain', label: '苦悶(腹)' },
  { key: '5', id: 'surprised', label: '驚き' },
  { key: '6', id: 'direct', label: '直接シェイプのみ' },
];

/** PainShape（Angry, Sad, Mouth=aa, Grit=ih, Blink）。PlayerFace.DefaultFacePain / DefaultBellyPain。 */
const FACE_PAIN = { angry: 0.85, sad: 0.62, aa: 0.20, ih: 0.95, blink: 1.0 };
const BELLY_PAIN = { angry: 0.93, sad: 0.24, aa: 0.52, ih: 0.40, blink: 1.0 };

/** 殴られて目を強く閉じるときの直接シェイプ（EyeSqueeze 0.8 / SqueezeBrowAngry 0.7 / SqueezeBrowSorrow 0.45）。 */
const SQUEEZE = { 'Fcl_EYE_Angry': 0.8, 'Fcl_BRW_Angry': 0.7, 'Fcl_BRW_Sorrow': 0.45 };

const zero = (): FaceWeights => Object.fromEntries(CHANNELS.map(c => [c, 0])) as FaceWeights;

export function faceWeights(mode: FaceMode, amount: number): FaceWeights {
  const w = zero();
  switch (mode) {
    case 'blink':
      w.blink = 1;
      break;
    case 'facePain':
    case 'bellyPain': {
      const s = mode === 'facePain' ? FACE_PAIN : BELLY_PAIN;
      w.angry = s.angry * amount;
      w.sad = s.sad * amount;
      w.aa = s.aa * amount;
      w.ih = s.ih * amount;
      // Unity: blink = Clamp01(shape.Blink * Clamp01(amount * 1.45))、squeeze は被弾で 1
      w.blink = Math.min(1, s.blink * Math.min(1, amount * 1.45));
      const squeeze = amount;
      w.Fcl_EYE_Angry = SQUEEZE.Fcl_EYE_Angry * squeeze;
      w.Fcl_BRW_Angry = SQUEEZE.Fcl_BRW_Angry * squeeze;
      w.Fcl_BRW_Sorrow = SQUEEZE.Fcl_BRW_Sorrow * squeeze;
      break;
    }
    case 'surprised':
      w.surprised = amount;
      break;
    case 'direct':
      w.Fcl_EYE_Angry = 1;
      w.Fcl_BRW_Angry = 1;
      w.Fcl_BRW_Sorrow = 1;
      break;
  }
  return w;
}
