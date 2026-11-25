// BodyPart.cs / StaggerTier.cs / HitResult.cs / AttackData.cs の列挙と小さな型。
import { CombatConstants } from './combatConstants';

/** 部位ダメージの対象。仕様書 §4.2 の「腕・脚・胴」に対応する。 */
export enum BodyPart {
  Arms = 0,
  Legs = 1,
  Torso = 2,
}

/** 怯みの段階。持続時間は CombatConstants.stunSeconds で解決する。 */
export enum StaggerTier {
  None = 0,
  Small = 1,
  Medium = 2,
  Large = 3,
  GuardBreak = 4,
}

/** 1 回のヒット判定の結果。演出側はこの値だけを見て再生モーションを選べばよい。 */
export class HitResult {
  constructor(readonly damage = 0, readonly stagger: StaggerTier = StaggerTier.None) {}

  get stunSeconds(): number {
    return CombatConstants.stunSeconds(this.stagger);
  }
}
