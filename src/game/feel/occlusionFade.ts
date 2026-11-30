// Feel/OcclusionFade.cs の移植。敵が「彼女とカメラの間」に入ったときだけ透けさせる。
//
// ベルトモードはカメラが彼女の真後ろにあるので、背後へ回られた敵が画面中央を塞ぐ。遮蔽している間だけ薄くする。
// ・フェードできる描画（Standard 相当の敵）は半透明にする
// ・できない描画（MToon の VRM）は、カメラに近いときだけ描画を切る
// マテリアルの差し替えは three.js 側の仕事なので、描画 1 つぶんを FadeRenderer として注入する。判定と不透明度の動きだけをここに置く。
import * as THREE from 'three';
import { Mathf } from '../../unity/math';

/** 彼女より奥でも、カメラからこの距離にいる敵は体が画面を覆うので薄くする（m）。 */
export const CloseBodyFadeDistance = 2.4;

/** 描画 1 つ。fadeable なものは半透明にし、そうでないものは描画の ON/OFF で代える。 */
export interface FadeRenderer {
  readonly fadeable: boolean;
  /** 元のマテリアルへ戻す。 */
  restore(): void;
  /** 半透明のマテリアルへ切り替えて alpha を設定する。 */
  setAlpha(alpha: number): void;
  /** 完全に消す（alpha <= 0.05）。 */
  setForceOff(off: boolean): void;
  /** fadeable でない描画の表示 ON/OFF。 */
  setEnabled(enabled: boolean): void;
}

/** 毎フレームの状況（敵・彼女・カメラ・拘束の状態）。 */
export interface OcclusionInput {
  readonly playerPosition: THREE.Vector3;
  readonly selfPosition: THREE.Vector3;
  readonly cameraPosition: THREE.Vector3;
  readonly cameraForward: THREE.Vector3;
  /** 世界の点を (viewport x, y, カメラからの奥行き z) に。 */
  project(world: THREE.Vector3): THREE.Vector3;
  readonly screenWidth: number;
  readonly screenHeight: number;
  /** この敵が馬乗りの攻撃役で起き上がりを塞いでいる間。 */
  readonly inMountShot: boolean;
  /** 壁拘束中。 */
  readonly wallShot: boolean;
  /** 壁の二人・三人がかりの正面ショットで、この敵が拘束役／アシスト／三人目。 */
  readonly splitShot: boolean;
  /** この敵が壁拘束の拘束役。 */
  readonly isWallCaptor: boolean;
  /** 壁拘束の拘束役と彼女の位置（InFrontOfWallShot 用）。拘束役が居なければ null。 */
  readonly wallCaptorPosition: THREE.Vector3 | null;
  /** 拘束中の拘束役と殴打役。消すと腹パン／顔パンの演出が成立しないので近接フェードから守る。 */
  readonly heldParticipant: boolean;
  /**
   * この敵が彼女の顔を実際に覆っている（フェードの有無を無視した幾何判定）。
   * 拘束役・殴打役・壁ショットの除外より優先する。顔が読めることを既定の要件にしているため。
   */
  readonly faceOccluder?: boolean;
}

export class OcclusionFade {
  /** 透け始めてから消えるまでの秒数。 */
  fadeSeconds = 0.10;
  /** 最も透けたときの不透明度。 */
  minAlpha = 0.25;
  /** カメラの目の前まで来た敵を「手前の塊」とみなす距離（m）。 */
  nearFadeDistance = 3.6;
  /** 彼女までの距離に対して、これより手前なら「手前の塊」とみなす比率。 */
  nearFadeRatio = 0.72;

  private _alpha = 1;
  private applied = false;
  private renderers: FadeRenderer[] = [];

  debugWhy = '';
  debugAngle = 0;
  debugDist = 0;
  debugPlayerDist = 0;

  /** いまの不透明度（1 = そのまま、0 = 完全に消えている）。顔の可視率の計測が、透けている敵を遮蔽から外すのに使う。 */
  get currentAlpha(): number { return this._alpha; }

  /** 描画対象を取り直す。VRM が後から差し込まれた場合にも使う。 */
  setRenderers(renderers: FadeRenderer[]): void {
    if (this.applied) this.apply(1);
    this.renderers = renderers;
    this.applied = false;
  }

  /** 毎フレーム。input が null（彼女かカメラが無い）なら何もしない。 */
  update(dt: number, input: OcclusionInput | null): void {
    if (!input) return;

    const inFrontOfWallShot = input.wallShot && !input.isWallCaptor && !input.splitShot && this.inFrontOfWallShot(input);

    let target = inFrontOfWallShot ? 0 : 1;
    // 顔を覆っているなら、拘束役・殴打役・壁ショットでも透かす。それ以外は従来どおり
    // 演出の当事者（heldParticipant / wallShot / inMountShot）をフェードから守る。
    const blocksFace = input.faceOccluder === true;
    if (!input.inMountShot && (blocksFace || (!input.heldParticipant && !input.wallShot && this.isOccluding(input)))) {
      target = this.minAlpha;
    }
    if (Math.abs(target - this._alpha) < 1e-5 && this.applied) return;

    this._alpha = inFrontOfWallShot || input.inMountShot || this.fadeSeconds <= 0.001
      ? target
      : Mathf.moveTowards(this._alpha, target, dt / this.fadeSeconds);

    this.apply(this._alpha);
  }

  /** カメラ → 彼女 の線の上に、彼女より手前で入っているか。 */
  isOccluding(input: OcclusionInput): boolean {
    const camPos = input.cameraPosition;
    const playerPoint = input.playerPosition.clone().add(new THREE.Vector3(0, 1.0, 0));
    const selfPoint = input.selfPosition.clone().add(new THREE.Vector3(0, 0.9, 0));
    const toPlayer = playerPoint.clone().sub(camPos);
    const toSelf = selfPoint.clone().sub(camPos);

    const playerDist = toPlayer.length();
    const selfDist = toSelf.length();
    this.debugPlayerDist = playerDist;
    this.debugDist = selfDist;

    if (playerDist < 0.01) { this.debugWhy = 'nodist'; return false; }

    // 彼女より奥にいてもカメラから近い敵は横から体が画面を覆う（決めの全身ショットで実測）。
    if (needsCloseBodyFade(selfDist, playerDist)) { this.debugWhy = `close dist=${selfDist.toFixed(2)}`; return true; }

    if (selfDist > playerDist) { this.debugWhy = 'behind'; return false; }

    // カメラに近い敵ほど画面上で大きく、少しずれていても視界を塞ぐ。「彼女までの距離に対してどれだけ手前か」で許容量を変える。
    const ratio = selfDist / playerDist;

    const vpSelf = input.project(selfPoint);
    const vpPlayer = input.project(playerPoint);

    this.debugAngle = toPlayer.angleTo(toSelf) * (180 / Math.PI);
    this.debugWhy = `ok ratio=${ratio.toFixed(2)}`;

    if (vpSelf.z <= 0 || vpPlayer.z <= 0) return false;

    // カメラがほとんど敵の中に入っている場合、画面座標の比較が成立しない。
    if (selfDist < 1.3) return true;

    // カメラの目の前まで来た敵は、画面端で体の一部だけが巨大に切れる。彼女を隠していなくても「手前の塊」として薄くする。
    if (selfDist < this.nearFadeDistance && ratio < this.nearFadeRatio) {
      this.debugWhy = `near ratio=${ratio.toFixed(2)} dist=${selfDist.toFixed(2)}`;
      return true;
    }

    const dx = (vpSelf.x - vpPlayer.x) * input.screenWidth;
    const dy = (vpSelf.y - vpPlayer.y) * input.screenHeight;
    const screenGap = Math.sqrt(dx * dx + dy * dy);

    // 手前にあるほど画面を大きく占めるので、許容する隔たりも広げる。
    const allowed = input.screenHeight * Mathf.lerp(0.46, 0.16, Mathf.clamp01(ratio));
    this.debugWhy = `ok ratio=${ratio.toFixed(2)} gap=${screenGap.toFixed(0)}/${allowed.toFixed(0)}`;
    return screenGap < allowed;
  }

  /** 腕や胴が画面を塞ぐので、敵の中心が画面外でも奥行きで判定する。 */
  inFrontOfWallShot(input: OcclusionInput): boolean {
    if (!input.wallCaptorPosition) return false;
    const middle = input.playerPosition.clone().add(input.wallCaptorPosition).multiplyScalar(0.5);
    return input.selfPosition.clone().sub(middle).dot(input.cameraForward) < 0.45;
  }

  apply(alpha: number): void {
    const faded = alpha < 0.995;
    for (const r of this.renderers) {
      r.setForceOff(alpha <= 0.05);
      if (!faded) {
        if (this.applied) r.restore();
        if (!r.fadeable) r.setEnabled(true);
        continue;
      }
      if (r.fadeable) r.setAlpha(alpha);
      // MToon は半透明にできないので、近いときだけ描画を切る
      else r.setEnabled(alpha > 0.55);
    }
    this.applied = faded;
  }

  /** 無効化。透けていたら元に戻す。 */
  disable(): void {
    if (this.applied) this.apply(1);
    this._alpha = 1;
  }
}

/** 彼女より奥にいても、カメラから近い敵は体が画面を覆うのでフェード対象にする。 */
export function needsCloseBodyFade(selfDistance: number, playerDistance: number): boolean {
  return selfDistance > playerDistance && selfDistance < CloseBodyFadeDistance;
}
