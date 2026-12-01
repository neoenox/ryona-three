// AI/EnemyGroup.cs + AI/EnemyRegistry.cs の移植。
// 複数の敵が一斉に殴ってこないようにする調停役（SPEC §5「同時攻撃は最大 2 体まで」を攻撃トークンの枚数で実装する）と、有効な敵の登録簿。
import * as THREE from 'three';

/** グループが読む敵の部分。 */
export interface GroupMember {
  readonly position: THREE.Vector3;
  /** 追いかける相手（彼女）の位置。無ければ null。 */
  readonly target: { readonly position: THREE.Vector3 } | null;
  readonly isAlive: boolean;
  readonly isFlanking: boolean;
}

/** 同時攻撃を調停するグループ。グループが無い場合、敵はトークンなしで単体行動する。 */
export class EnemyGroup<B extends GroupMember = GroupMember> {
  /** 同時に予備動作〜攻撃に入れる敵の数（RyonaConfig.Group.MaxAttackers。SPEC §5 の上限は 2）。 */
  maxAttackers: number;

  private readonly _members: B[] = [];
  private readonly _attackers: B[] = [];

  get memberCount(): number { return this._members.length; }
  get attackerCount(): number { return this._attackers.length; }
  /** 登録されている敵。読み取り専用（間合いの重なり回避に使う）。 */
  get members(): readonly B[] { return this._members; }
  /** 登録順の番号。待機位置を左右に振り分けるのに使う。 */
  indexOf(brain: B): number { return this._members.indexOf(brain); }
  /** 攻撃トークンを取得できる空きがあるか。 */
  get hasFreeSlot(): boolean { return this._attackers.length < Math.max(1, this.maxAttackers); }

  /** maxAttackers は RyonaConfig.Group.MaxAttackers（無いときは 2）。 */
  constructor(maxAttackers = 2) {
    this.maxAttackers = maxAttackers;
  }

  /** 敵を登録する。 */
  register(brain: B | null): void {
    if (!brain) return;
    if (!this._members.includes(brain)) this._members.push(brain);
  }

  /** 敵の登録を解除し、持っていれば攻撃トークンも返す。 */
  unregister(brain: B | null): void {
    if (!brain) return;
    remove(this._members, brain);
    remove(this._attackers, brain);
  }

  /** 攻撃トークンを取る。既に持っていれば true、空きが無ければ false。false を返した敵は待機中も回り込み続けること（棒立ちにしない）。 */
  tryAcquireAttackToken(brain: B | null): boolean {
    if (!brain) return false;
    if (this._attackers.includes(brain)) return true;

    // 同じ側にいる手前の敵を追い越して攻撃権を取らない。一列では奥の敵が権利を取ると、手前の敵に塞がれて進行が止まる。
    if (this.isBlockedByNearer(brain)) return false;

    // maxAttackers を実行中に減らしても、既に持っている敵の権利は取り上げない。新規の取得だけを止めるので、次の解放から新しい上限が効く。
    if (this._attackers.length >= Math.max(1, this.maxAttackers)) return false;

    this._attackers.push(brain);
    return true;
  }

  /** 同じ側のより手前に仲間がいて、前へ出られないか。掴み中の仲間も数える（掴みを解いても彼女の前に残り、奥の敵を塞ぎ続ける）。 */
  isBlockedByNearer(brain: B | null): boolean {
    if (!brain || !brain.target) return false;
    const targetX = brain.target.position.x;
    const own = brain.position.x - targetX;
    for (const other of this._members) {
      if (!other || other === brain || !other.isAlive || other.isFlanking) continue;
      const offset = other.position.x - targetX;
      if (own * offset > 0 && Math.abs(offset) < Math.abs(own) - 0.05) return true;
    }
    return false;
  }

  /** 演出が順番を決めている一発（挟み撃ちの腹パン・締め）のために、並びや上限を見ずに攻撃トークンを取る。通常の攻撃の抽選からは呼ばないこと。 */
  forceAcquireAttackToken(brain: B | null): void {
    if (brain && !this._attackers.includes(brain)) this._attackers.push(brain);
  }

  /** 攻撃トークンを返す。持っていなくても安全に呼べる。 */
  releaseAttackToken(brain: B | null): void {
    if (brain) remove(this._attackers, brain);
  }

  /** この敵が攻撃トークンを持っているか。 */
  hasAttackToken(brain: B | null): boolean { return !!brain && this._attackers.includes(brain); }

  /** すべての攻撃トークンを返す。シーン切り替え時の保険。 */
  releaseAllTokens(): void { this._attackers.length = 0; }

  /** 無効化中にトークンを持ち越すと、再有効化後に誰も殴れなくなる。 */
  disable(): void { this._attackers.length = 0; }
}

function remove<T>(list: T[], item: T): void {
  const i = list.indexOf(item);
  if (i >= 0) list.splice(i, 1);
}

/** 有効な敵の登録簿（EnemyRegistry）。登録順（おおむね生成順）を保つ。無効化・破棄で登録を外す。 */
export class EnemyRegistry<B> {
  private all: B[] = [];
  private snapshot: readonly B[] = [];
  private dirty = true;

  /** 現在有効な敵のスナップショット。列挙中に敵が倒れてもコレクションは壊れない。変更時だけ配列を作り直す。 */
  get list(): readonly B[] {
    if (this.dirty) { this.snapshot = this.all.slice(); this.dirty = false; }
    return this.snapshot;
  }
  /** 登録順の先頭。 */
  get first(): B | null { return this.all.length > 0 ? this.all[0] : null; }
  get count(): number { return this.all.length; }
  /** 配列が要る呼び出し側向け。list とは別のコピーを返す。 */
  copy(): B[] { return this.all.slice(); }

  register(brain: B | null): void {
    if (!brain) return;
    if (!this.all.includes(brain)) { this.all.push(brain); this.dirty = true; }
  }
  unregister(brain: B | null): void {
    if (!brain) return;
    const i = this.all.indexOf(brain);
    if (i >= 0) { this.all.splice(i, 1); this.dirty = true; }
  }
  /** テストやシーン再読込で静的状態を捨てるときに使う。 */
  clear(): void { this.all = []; this.snapshot = []; this.dirty = false; }
}
