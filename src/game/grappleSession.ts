// GrappleSession.cs（Unity: RyonaGame/Runtime）の移植。
// 1 回の拘束の状態（誰が・どの種類か）を 1 か所に持つ。カメラ・ポーズ・HUD はここだけを見ればよい。
import { GrappleKind } from '../core';

/**
 * セッションが敵について知る必要があること（Unity では EnemyBrain）。
 * ゲーム側の敵クラスがこの形を満たせばよい。
 */
export interface SessionBrain {
  readonly isAlive: boolean;
  /** Unity の isActiveAndEnabled（場に出ていて動いている）。 */
  readonly isActiveAndEnabled: boolean;
}

export class GrappleSession<B extends SessionBrain = SessionBrain> {
  /** 掴み方。引き渡しで変わる（背中・押さえつけ・ベアハッグ）。 */
  kind: GrappleKind = GrappleKind.Back;
  /** 拘束している敵。引き渡しで入れ替わる。 */
  captor: B | null = null;
  /** 拘束の残り秒（時間切れで解ける種類だけ意味がある）。 */
  limitRemaining = 0;
  /** 掴まれてからの経過秒（正面拘束の猶予に使う）。 */
  heldSeconds = 0;
  /** もがき入力を抑止している残り秒（演出中）。 */
  suppressRemaining = 0;
  /** ピンポン演出中。連打による離脱を止め、踏みとどまり入力だけを受ける。 */
  pinballActive = false;
}
