// VrmCharacterSlot.cs の移植。「ファイルを置くだけ」で VRM を差し込む受け口。
// ファイルが無ければ null を返し、呼び出し側はカプセル／プリミティブのまま動かせる。
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';

export interface VrmSlotSettings {
  /** VRM の向き補正（度）。正面が逆なら 180。 */
  yawOffset: number;
  /** VRM の身長の倍率（VRoid 出力はメートルなので通常 1）。 */
  scale: number;
}

export interface VrmSlotOptions {
  /** StreamingAssets 相当の URL（既定 /mio_v1.vrm）。 */
  fileName?: string;
  /** 設定（RyonaConfig.VrmSlot から渡す）。 */
  settings?: () => VrmSlotSettings;
  /** VRM をぶら下げる先。 */
  mount?: THREE.Object3D;
  /** 読み込み完了の通知（成功・失敗どちらでも）。 */
  onFinished?: (loaded: boolean) => void;
  log?: (message: string) => void;
}

/** VRM を読み込んで差し込むスロット。 */
export class VrmCharacterSlot {
  vrm: VRM | null = null;
  private disposed = false;
  private readonly fileName: string;
  private readonly settings: () => VrmSlotSettings;
  private readonly mount: THREE.Object3D | null;

  constructor(private readonly scene: THREE.Scene, opts: VrmSlotOptions = {}) {
    this.fileName = opts.fileName ?? 'mio_v1.vrm';
    this.settings = opts.settings ?? (() => ({ yawOffset: 0, scale: 1 }));
    this.mount = opts.mount ?? null;
  }

  get loaded(): boolean { return this.vrm !== null; }
  get fullPath(): string { return `${import.meta.env.BASE_URL}${this.fileName}`; }

  /** 読み込む。失敗しても例外は投げず、onFinished(false) だけ出す。 */
  async load(onLoaded?: (vrm: VRM) => void): Promise<VRM | null> {
    const opts = this.settings();
    const loader = new GLTFLoader().register(p => new VRMLoaderPlugin(p));
    try {
      const gltf = await loader.loadAsync(this.fullPath);
      if (this.disposed) { this.disposeVrm(gltf.userData.vrm as VRM); return null; }
      const v = gltf.userData.vrm as VRM;
      VRMUtils.removeUnnecessaryVertices(gltf.scene);
      VRMUtils.combineSkeletons(gltf.scene);
      gltf.scene.traverse(o => { o.frustumCulled = false; o.castShadow = true; });
      (this.mount ?? this.scene).add(gltf.scene);
      v.scene.rotation.y = opts.yawOffset * Math.PI / 180;
      v.scene.scale.setScalar(opts.scale);
      tuneHairSprings(v);
      this.vrm = v;
      onLoaded?.(v);
      return v;
    } catch {
      return null;
    }
  }

  /** 設定が変わったときに呼ぶ（RyonaConfig のホットリロード相当）。 */
  applySettings(): void {
    const s = this.settings();
    if (!this.vrm) return;
    this.vrm.scene.rotation.y = s.yawOffset * Math.PI / 180;
    this.vrm.scene.scale.setScalar(s.scale);
  }

  /** シーン破棄・再読み込みで VRM を手放す。 */
  dispose(): void {
    this.disposed = true;
    if (this.vrm) this.disposeVrm(this.vrm);
    this.vrm = null;
  }

  private disposeVrm(vrm: VRM | null | undefined): void {
    if (!vrm) return;
    vrm.scene.parent?.remove(vrm.scene);
    VRMUtils.deepDispose(vrm.scene);
  }
}

/**
 * このモデルの髪は gravityPower = 0 で出力されていて、重力が全く効かない。
 * そのままだと髪が頭に剛体のように追従し、前屈みでも倒れても形を保った板に見える。
 * 髪（名前に Hair を持つボーン）だけ重力を効かせ、形を保つ剛性は残しつつ垂れるようにする。
 */
const hairJointsPerVrm = new WeakMap<VRM, { settings: { gravityPower: number; dragForce: number; stiffness: number }; baseGravity?: number; baseStiffness?: number }[]>();

function tuneHairSprings(vrm: VRM): void {
  const manager = vrm.springBoneManager;
  if (!manager) return;
  const hair = [];
  for (const joint of manager.joints) {
    if (!/hair/i.test(joint.bone.name)) continue;
    joint.settings.gravityPower = 0.8;
    joint.settings.dragForce = Math.min(joint.settings.dragForce, 0.3);
    joint.settings.stiffness = Math.min(joint.settings.stiffness, 0.35);
    // 髪のジョイントにはコライダーが1つも割り当てられていない（出力漏れ）。
    // そのため髪が頭・顔を貫通して被さる。モデル内の全コライダーグループを割り当てる。
    const groups = Array.from(manager.colliderGroups ?? []);
    if (groups.length > 0 && (joint.colliderGroups?.length ?? 0) === 0) {
      joint.colliderGroups = groups as never;
    }
    (joint as { baseGravity?: number; baseStiffness?: number }).baseGravity = joint.settings.gravityPower;
    (joint as { baseGravity?: number; baseStiffness?: number }).baseStiffness = joint.settings.stiffness;
    hair.push(joint);
  }
  hairJointsPerVrm.set(vrm, hair);
}

/**
 * 伏せている間は髪の重力を強めて床へ散らばらせる。普段の剛性のままだと
 * 頭にまとわりついて顔を覆い、横向きの顔が見えなくなる（実機キャプチャで確認）。
 */
export function setHairProneDrape(vrm: VRM, amount: number): void {
  const hair = hairJointsPerVrm.get(vrm);
  if (!hair) return;
  for (const joint of hair) {
    // 毎フレーム元の値から計算する（現在値に掛けると逓減して戻らなくなる）。
    joint.settings.gravityPower = (joint.baseGravity ?? 0.8) + amount * 2.4;
    joint.settings.stiffness = (joint.baseStiffness ?? 0.35) * (1 - amount * 0.55);
  }
}
