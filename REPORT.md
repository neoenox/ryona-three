# three.js 移植スパイク — 所見と見積もり（2026-11-23）

Unity 版（`ryona-action/MioPrototype`、Unity 6000.4.5f1 + UniVRM 1.0）の見た目の要が three.js で出るかを、
壁拘束＋腹パン＋表情の 1 場面だけで確かめた。Unity 側のリポジトリは読むだけで、変更していない。

## 起動

```powershell
cd C:\gemini-desktop\ryona-three-spike
npm install          # 初回のみ
npm run dev          # http://localhost:5173/
```

VRM は `public/mio_v1.vrm`（`MioPrototype/Assets/StreamingAssets/mio_v1.vrm` のコピー。`.gitignore` 済み）。

| キー | 動作 |
|---|---|
| 1〜6 | 表情: 通常 / 目を閉じる / 苦悶(顔) / 苦悶(腹) / 驚き / 直接シェイプだけ |
| 0 / 右のスライダー | 手動（9 チャンネルを直接動かす） |
| Space / P | 一時停止 / 再開 |
| S | もがき ON/OFF（髪の揺れを見る） |
| R | 壁拘束を最初からやり直す |
| C | カメラ: 斜め前（既定）/ 正面寄り / 顔アップ |
| H | 敵の表示 |

コンソールから `spike.paused = true; spike.restart(); spike.advance(6.2)` のように固定ステップで進めて撮れる
（`spike.state()` で段階・HP・腹ダメージ、`spike.visibility()` で顔の可視率、`spike.weights()` で表情の重み、`spike.perf()` で FPS）。

URL の起動オプション（Unity の `-flag` に当たる）: `?loop`（終わったら自動でやり直す）、`?speed=0.5`（時間の速さ）、
`?paused`、`?nosway`、`?cam=1`、`?wallhandgap=0.09`（Unity の `-wallhandgap`）。

## 構成（約 600 行）

| ファイル | 内容 | Unity 側の対応 |
|---|---|---|
| `src/main.ts` | 読み込み・シーン・姿勢・表情の流し込み・HUD・撮影 API | `VrmCharacterSlot` / `CharacterAnimator` / `PlayerFace` の一部 |
| `src/ik.ts` | `aim` / `solveTwoBone` | `ProceduralRig.Aim` / `ProceduralRig.SolveTwoBone`（ほぼ逐語訳） |
| `src/face.ts` | `DefaultFacePain` / `DefaultBellyPain` / 目の squeeze の配合 | `PlayerFace.cs` |
| `src/enemy.ts` | カプセルと球の人形。左腕で手首を押さえ、右腕で腹を殴る | `EnemyFigure`（描画はプリミティブ） |

## 確認した結果（1〜5）

ブラウザで撮った画は `shots/` にある。

1. **VRM と MToon、髪の SpringBone**: `@pixiv/three-vrm` 3.5.5 でそのまま読めた（VRM 1.0、`VRMC_materials_mtoon`、
   SpringBone 27 本、joint 81、collider 28）。MToon の陰影・アウトラインは Unity 版の撮影と同じ質感に見える。
   髪の揺れは数値でも確かめた: 頭基準で、もがき 0.7 秒で最大 5.7cm、腹パン直後で 26cm 動く。
2. **表情**: Expression の `blink / angry / sad / aa / ih / surprised` と、どの Expression にも割り当てられていない
   `Fcl_EYE_Angry / Fcl_BRW_Angry / Fcl_BRW_Sorrow` の直接書き込みが、どちらも効く（`shots/face-*.png`）。
   直接シェイプは `vrm.update()` の **あと** に `morphTargetInfluences` へ書く（Unity で Expression の後に
   `SetBlendShapeWeight` するのと同じ順序）。このモデルは同名シェイプが 7 メッシュにあり、全部へ書く必要がある。
3. **手続き的な姿勢**: 頭上の壁へ手首を固定する 2 ボーン IK（`WallStickHeight 1.62` / `WallHandGap 0.075` /
   肘の極 `poleSpread 0.50→0.62`、掌を壁へ向ける・指を開く）と、腹パンで上体が前へ折れる動き（spine/chest/
   upperChest へ配り、腰を引いて膝を抜く）。肘が外・やや後ろへ開いた形は Unity 版 `wallpin` の撮影
   （`Verify/preview/wallpin-20261121-204731/sheet.png` の #60 以降）と同じ。
4. **敵**: カプセル・球の人形。左腕で手首を押さえ、右腕で 引く→打つ→当てたまま→戻す の腹パン。
5. **カメラ**: 敵の反対側の斜め前から固定。Unity の `FaceVisibility` を簡易に移した可視率（顔の 5 点を
   レイキャストで敵のメッシュに対して判定）は、腹パンの全区間で 100%。

### 撮って直したこと

- 腹パンで首と頭まで前へ倒すと、**前髪が顔に落ちて表情が読めなかった**（`shots/punch-before-headfix.jpg`）。
  敵の遮蔽ではないので可視率は 100% のまま — Unity 側の AGENTS.md にある「測れないもの」がそのまま再現した。
  首・頭を起こし返して直した（`shots/wallpin-punch.jpg`）。
- 1 フレームのロジック（姿勢・IK・表情・SpringBone、描画なし）は **約 0.8ms**（ブラウザの画面内で計測）。

## Unity 版と見比べた所見

| 項目 | 所見 |
|---|---|
| MToon の質感 | 差は見つけられなかった（影色・リム・アウトラインとも同等）。同じライト条件で並べた厳密な比較はしていない。 |
| 照明・影 | 違いは照明とポスト処理に出る。Unity 版はスカイボックス＋落ち影＋被弾時の赤いビネット。スパイクは半球光＋平行光＋PCF の落ち影だけで、ポスト処理は無い。 |
| 髪の揺れ | 揺れ方の傾向は同じ。ただし Unity 版は `VrmHairSpring` で stiffness ×0.30・drag ×0.45・状態ごとの重力を実行時に変えており、スパイクはファイルの値そのまま。three-vrm の joint の `settings` は書き換えられるので移せる。 |
| 髪の静止位置 | 腹パンのあと 4 秒たっても、髪の先が元の位置から最大 31cm 離れたまま止まった（肩のコライダーの前後どちらに落ちるかで、安定する位置が 2 つある）。Unity 版にも `VrmHairBodyMargin` / `VrmHairWallClamp` があるので、同じ補正を移す必要がある。 |
| 表情 | 配合を同じ値にすると同じ顔になる。顔アップのカメラが上から見下ろすと前髪が眉を隠す点も Unity と同じ。 |
| 腕の IK | 同じ式・同じ定数で同じ形になった。Unity の左手系と three.js の右手系の差は「彼女の右 = Unity の +X = three.js の −X」と読み替えるだけで済んだ（下の注意を参照）。 |
| 敵 | Unity 版のロボットは関節に黒い球があり、もっと細かい。スパイクは胴・頭・腕・脚のカプセルだけ。 |

## 全部を移す場合の見積もり

Unity 側のランタイムは約 4 万行（`RyonaGame/Runtime` 40,341 行、うち `Rig` 7,724 / `Feel` 8,840 /
`AI` 5,231 / `Debug` 4,011）＋ `RyonaCore` 2,680 行、テスト約 10,500 行。
物理・ナビメッシュ・パーティクルへの依存はほとんど無い（`Physics.` 3 ファイル、`CharacterController` 4 ファイル、
NavMesh / ParticleSystem 0）。中身の大半は `Vector3` / `Quaternion` の計算で、言語を移すだけで動く種類のコード。

### 移しやすい部分

| 領域 | 根拠 | 目安 |
|---|---|---|
| `RyonaCore`（2.7k 行） | `UnityEngine` を一切 using していない純ロジック。TS へほぼ機械的に移せ、EditMode テストも vitest で数秒になる。 | 2〜3 日 |
| VRM 読み込み・MToon・表情・SpringBone | スパイクで確認済み。`PlayerFace` の配合・まばたき・声の母音もそのまま移せる。 | 3〜5 日 |
| `FaceVisibility` | スパイクで 30 行。`EnemyFigure` の形状に対する線分交差も素直に移せる。 | 1 日 |
| HUD・メニュー（`MatchHud` / `PauseMenu` / `TitleGate` 約 1.4k 行） | HTML/CSS の方が楽。 | 2〜3 日 |
| 撮影・検証（`preview.py` / `motion_audit.py`） | ビルドが要らない。Playwright で固定ステップを進めて PNG を撮れば、同じ「コマ送り・差分」が数十秒で回る。 | 2 日 |
| 当たり判定 | `CharacterController` ＋数回のキャストだけなので、カプセル対箱の自前判定で足りる。 | 2〜3 日 |

### 難しい部分

| 領域 | 理由 | 目安 |
|---|---|---|
| **座標系（全体に効く）** | Unity は左手系、three.js は右手系。VRM は両方で +Z が正面だが、左右（X）が反転する。`transform.right` が 109 箇所、`Quaternion.Euler` 47、`LookRotation` 71、world 回転の代入 113、local 回転の代入 52。**位置は x を反転、回転は (x, −y, −z, w)、`Cross` は符号反転、`AngleAxis` は角度反転**という規則で機械的に変換できるが、1 箇所でも漏れると肘・膝が逆へ曲がる。先に「Unity 互換の数学ライブラリ」（`Vector3.Cross` / `Quaternion.AngleAxis` / `LookRotation` / `FromToRotation` を Unity の意味で返すもの）を作り、その上へ逐語訳するのが安全。スパイクの IK は向きの関係だけで書かれているので、この差に当たらなかった。 | 基盤 3〜5 日＋移植中ずっと |
| **リグ・姿勢（`Rig` 7.7k ＋ `AI` 5.2k 行）** | Unity 側は `Animator.GetBoneTransform` の生ボーン（VRoid のローカル軸）に、ローカル回転の定数を多く書いている。three-vrm の正規化ボーン（レスト姿勢が単位回転）を使うと定数の意味が変わる。生ボーン（`getRawBoneNode`、`autoUpdateHumanBones = false`）で移せば軸は同じになるが、上の左右反転は残る。姿勢ごとに撮って合わせ直す作業が要る。 | 3〜4 週 |
| **演出（`Feel` 8.8k 行）** | `HeldBellyPunchDirector` / `CameraDirector` / `HitStop` / `PinballDirector` などはロジックとしては移せるが、カメラワークは「顔が映る」の条件で 1 場面ずつ撮り直して詰めた値。移したあと全場面を撮って比べ直す必要がある。 | 2〜3 週 |
| 拘束の状態機械（`EnemyBrain*` / `PlayerGrapple*` / `GrappleSession` 約 6k 行） | ロジックは素直だが、PlayMode テストが前提にしているタイミング・段階が多い。テストを先に移して、それを満たすように移す。 | 1.5〜2 週 |
| 髪の補正 | `VrmHairSpring`（状態で stiffness・重力を変える）、`VrmHairBodyMargin` / `VrmHairWallClamp`（コライダーの調整・壁へのめり込み防止）。three-vrm にも同じ API はあるが、髪の静止位置が 2 つに割れる問題が出たので、調整が要る。 | 3〜5 日 |
| ポスト処理・音 | 被弾の赤いビネット・ヒットフラッシュは `postprocessing` で作れる。`ProceduralSfx` と音声は Web Audio へ。音声素材は gitignore 済みなので配信の仕方を決める必要がある。 | 1 週 |
| テスト（約 10.5k 行） | ロジック系は vitest へ移せて速くなる。描画を前提にした PlayMode テスト（顔の可視率など）は Playwright＋ヘッドレス Chrome で組み直す。 | 1.5〜2 週 |

**合計の目安: 1 人で 10〜14 週**（AI と並べて作業して 6〜9 週）。大半は「移す」より「移したあと撮って合わせ直す」時間。

### 進め方の提案

1. 先に Unity 互換の数学層と `RyonaCore` を移し、EditMode テストを vitest で通す（座標系の規則をここで固める）。
2. 1 場面（壁拘束）を縦に通す: 状態機械 → 姿勢 → カメラ → 表情。Unity 版と同じフレーム番号で並べて撮る仕組みを先に作る。
3. 残りの場面を 1 つずつ移す。移した場面から Unity 版を参照用に残し、並行期間を設ける。

全部を移さずに、**撮影・調整のループだけ three.js で回す**（姿勢・表情・カメラの値を three.js で詰めて Unity へ戻す）という
中間案もある。ただし同じ姿勢コードを 2 つの言語で持つことになり、ずれていくので長くは続かない。

## RyonaCore の移植（2026-11-23、移植の 1 段目）

`MioPrototype/Assets/RyonaCore/Runtime`（13 ファイル・約 1,800 行、`UnityEngine` 非依存）を `src/core/` へ、
EditMode テスト（10 ファイル・63 件）を `tests/core/` の vitest へ移した。

```powershell
npm test        # vitest run。63 件・約 0.3 秒
```

| Unity（C#） | TypeScript |
|---|---|
| `BodyPart` / `StaggerTier` / `HitResult` | `src/core/types.ts` |
| `CombatConstants` | `src/core/combatConstants.ts` |
| `BodyDamage` / `AttackData` / `CombatState` / `DamageResolver` | `src/core/combat.ts` |
| `GrappleResistance` / `EnemyRole` / `PinOwnerRules` / `PinballRules` / `ArenaPlan` / `WristLockRules` | `src/core/rules.ts` |
| `BodyOverlap` | `src/core/bodyOverlap.ts` |
| `JointRom` | `src/core/jointRom.ts` |

- **結果**: 63 件すべて通った（Unity 側の `[Test]` も 63 件）。値を 1 つわざと変えると該当テストが落ちることも確かめた。
- **命名**: メソッド・プロパティは TS の慣習で camelCase（`Resolve` → `resolve`、`Hp` → `hp`）。定数は Unity と同じ名前
  （`CombatConstants.MaxHp`）、段階で値が変わる関数は camelCase（`WallGangWindup(i)` → `wallGangWindup(i)`）。
- **読み替えたところ**:
  - `AttackData.Flinch`（計算済みの値）→ `flinchValue`。フィールドの `flinch` と名前がぶつかるため。
  - `BodyDamage[part]`（インデクサ）→ `body.get(part)`。
  - `JointRomTally.TryGetWorst(..., out r)` → `worstOf(...)`（無ければ `undefined`）。
  - `ArgumentOutOfRangeException` → `RangeError`。
  - `ArenaPlan.ArenaOf` の int 除算 → `Math.trunc`。`string.CompareOrdinal` → `compareOrdinal`（UTF-16 単位の比較で同じ結果）。
  - `BodyVec3` は `{ x, y, z }` のインターフェースにした。three.js の `Vector3` をそのまま渡せる。
- **数値の精度**: C# は `float`（32bit）、JS は 64bit。今のテストは誤差の許容付きなので差は出ていない。
  `GrappleResistance` のように「浮動小数の誤差で回数がずれる」箇所は、Unity 側ですでに回数で数える形になっている。
- **座標系**: Core には向きの計算が無いので、左手系・右手系の差は出ない（`WallGangThirdLateral` などの
  「+X 側」は Unity の座標で書かれた値なので、ゲーム側で使うときに X を反転する）。

## RyonaGame の簡単な部分の移植（2026-11-23、移植の 2 段目）

`RyonaGame/Runtime` のうち Unity の API にほとんど触れない 2 本を `src/game/` へ移した。テストは合計 **93 件**（約 0.4 秒）。

| Unity（C#） | TypeScript | テスト |
|---|---|---|
| `Mathf`（使う分だけ: `Clamp01` / `Lerp` / `SmoothStep` / `MoveTowards`） | `src/game/mathf.ts` | Unity と同じ式になっているか 3 件 |
| `GrappleSession`（381 行）・`SplitStrike`・`WallStage` | `src/game/grappleSession.ts` | 17 件（うち 1 件は Unity の PlayMode `GrappleSessionTests` の移植） |
| `LaunchOptions`（136 行） | `src/game/launchOptions.ts` | 10 件（Unity 側には単体テストが無いので仕様から書いた） |

- **`GrappleSession`**: 敵の型（Unity の `EnemyBrain`）は、セッションが使う `isAlive` / `isActiveAndEnabled` だけの
  インターフェース `SessionBrain` にした。そのため Unity では GameObject が要って PlayMode でしか回せなかったテストが、
  ただのオブジェクトで回る。追加したテストは段階ごとの重み（拘束役が詰める距離・ずり落ち・掴み直し・押さえつけ）と、
  Y 字で腕を取る順番とタイミング（二体目の右腕が 0.30 秒待って 0.55 秒、一拍 0.35 秒、拘束役の左腕が 0.6 秒）、
  重みが 1 フレームで飛ばないこと（`motion_audit.py` で見ている「飛び」の数値版）。
- **`LaunchOptions`**: ブラウザには起動引数が無いので、URL のクエリを同じ形に読み替える
  （`?pintest&pinburstframes=200` → `-pintest -pinburstframes=200`）。Electron で本物の引数があるときは
  `LaunchOptions.fromArgs(process.argv)` で作る。大文字小文字を区別しない・`-key value` の形も読む・
  `TryFloat` / `TryInt` が受け付ける数値の形は Unity 版と同じにした。
- 画面へのつなぎは「移した分を画面へつないだ」の節を参照（段階を時間で進める側は `src/game/wallSequence.ts`）。

## RyonaConfig の移植（2026-11-23、移植の 3 段目）

`Config/RyonaConfig.cs`（529 行）と `ConfigurableMonoBehaviour.cs` を `src/game/config/ryonaConfig.ts` へ移した。
テストは合計 **257 件**（約 1 秒）。

```powershell
npm run config:import   # Unity の RyonaConfig.asset → src/game/config/RyonaConfig.json
```

- **値の流れ**: Unity では `Resources/RyonaConfig.asset` が真実源。`tools/asset-to-json.ts` がそれを JSON へ書き出し、
  ゲームは「TS の既定値（= C# の初期化子）に JSON を重ねた値」を `RyonaConfig.instance` で読む。
  アセットに無い項目が既定値になるのは Unity と同じ振る舞い。
- **分かったこと**: いまの `.asset` には `Camera` の節しか保存されておらず、その値も C# の初期化子と同じ。
  つまり現状のゲームは、全項目が C# の初期化子の値で動いている。
- **読み替えたところ**:
  - Unity の YAML の bool は `0` / `1` なので、既定値が bool の項目は数値を bool に直す。
  - `Vector3` / `Color` は `{x,y,z}` / `{r,g,b,a}`。足りない成分は既定値のまま。
  - C# 側に無い項目・型が違う値は捨てて警告を出す（フィールドの改名・削除に気づける）。
  - `EnemySettings.Clone()` → `RyonaConfig.cloneEnemy()`。
  - `OnConfigChanged` / `ConfigurableMonoBehaviour` → `RyonaConfig.onChanged(listener)`（解除関数を返す）。
    Unity のインスペクタ編集（`OnValidate`）の代わりに、開発中は `RyonaConfig.json` を保存すると
    ページを読み直さずに再適用する（Vite の HMR）。
  - `[Range]` / `[Min]` はインスペクタ上の制限なので、実行時には確かめない（Unity と同じ）。
- **テスト**:
  - YAML の読み取り（入れ子・フロー形式・CRLF・扱わない形は例外）。
  - 既定値への重ね方（bool の変換、欠けた成分、未知の項目の警告、既定値が共有されないこと）。
  - いまの JSON が警告なしで読め、既定値と一致すること。
  - 敵ごとのコピーと購読・解除。
  - **既定値の突き合わせ**（`tests/game/ryonaConfigParity.test.ts`）: Unity 側の `RyonaConfig.cs` を読み、148 項目の
    初期化子と TS の既定値が一致すること・TS だけの項目が無いことを確かめる。移植期間中に片方だけ変えたらここで落ちる。
    隣に `ryona-action` が無い環境では飛ばす。手で写した既定値は全項目一致した。

## 移した分を画面へつないだ（2026-11-23、移植の 4 段目）

試作の画面の「0.6 秒で腕が上がる・Space で殴る」という固定の動きをやめ、移した Core・`GrappleSession`・`RyonaConfig`・
`LaunchOptions` で動かすようにした。画面は拘束の状態を読んで描くだけになった。

- **`src/game/wallSequence.ts`（新規）**: Unity の `PlayerGrapple.Wall.cs`（`TickWallTransition` と `WallSplitRoutine`）と
  `WallAdhereWeight` を、画面から独立した形で写したもの。
  - 壁の段階: 掴み 0.22 → せり上がり 0.46 → 飛ぶ 0.30 → 叩きつけ 0.13 → もたれる 0.57 → 掴み直し 0.28 → 引き上げ 0.52 → 手首固定
    （各秒数は Unity の値。合計 2.48 秒）。
  - 手首固定のあと二体目が着き、右腕（0.55 秒）→ 一拍（0.35 秒）→ 左腕（0.6 秒）の順に Y 字へ引き出す（`GrappleSession`）。
  - 腹パン 6 発を二人が交互に打つ。振りかぶり・間隔・重さ・疲労は `CombatConstants.wallSplit*`（序盤 3 発は軽く速く、締めの 1 発は 2 倍の重さ）。
  - 当たるたびに `PlayerStats.receiveHit` で被弾を計算する（次の節）。HP は 100 → 80、腹ダメージは 62.5（上限 100）、ひるみは 25 が溜まる。
  - テスト 14 件（段階の順と長さ、貼り付きの立ち上がり、打つ順番・間隔・倍率、ダメージの合計、二体目が倒れていたら始まらないこと 等）。
- **画面（`main.ts` / `enemy.ts`）**:
  - 腕の IK の重みは `GrappleSession` から読む（掴み直し・貼り付き・Y 字）。手首が正面へ出る Y 字と、掌を壁へ向ける処理も
    Unity の `SolveOverheadArms` と同じ式で入れた。
  - 彼女の位置は段階で動く（飛ぶ → 壁へ叩きつけ → 押さえつけで壁際へ）。もたれる段階では壁に沿ってずり落ち、脚の長さから腰の下がりを
    求めて足が床に残るようにした。
  - 被弾の揺れとヒットストップは `RyonaConfig.instance.Feel`（`ReceivedHitStop` / `ReceivedShake` など）の値で動く。
    締めの 1 発は `HeavyHitStopScale` / `HeavyShakeScale` が掛かる。
  - 敵は 2 体。手首を持つ腕と殴る腕は、肩が手首に近い方で毎フレーム決める。
  - HUD に、段階・経過・HP・腹ダメージ・腹パンの数・押さえつけ/貼り付き/Y 字の重みを出す。
- **撮って直したこと（顔が映る）**: `FaceVisibility` 相当の可視率を全期間（約 10 秒・310 コマ）で測りながら直した。
  1. 拘束役が掴む位置がカメラと彼女の間で、序盤の顔の可視率が 0% だった → 拘束役をカメラ側の左前へ。
  2. 拘束役が右前から左前へ回り込むとき、一瞬カメラの前を横切って 0% → 最初から左前に立たせ、左手首を持たせる（Unity の持ち方と同じ）。
  3. それでも拘束役の腕（手首を持つ腕・殴る腕）が顔の前に重なって、310 コマ中 58 コマが 75% 未満 → カメラを少し見下ろす高さ（1.45 → 1.95m）へ。
     **310 コマすべて 100%** になった。
  - 実時間で動かすと、被弾のカメラ揺れで最小 80% まで下がる（5 点のうち 1 点）。
  - 掴み直し・引き上げの 0.8 秒だけは、カメラ側の拘束役の腕が上がった手の前を通る
    （`shots/wall-0-regrip-captor-arm-over-face.jpg`、顔は見えている）。
- **性能**: 実時間で 120fps（モニタ上限）。1 フレームの処理は進行・IK・表情・髪で約 1ms、描画で約 0.6ms。
- 撮影した画は `shots/wall-*.jpg`（叩きつけ・手首固定・二人がかりの 1 発目・3 発目）。

Unity にあるが、この試作に入れていないもの: 膝蹴りの段階、猶予中の連打脱出、3 人がかり、二体目が実際に歩く動き
（到着の時間だけ 1.6 秒で補間している）。

次の候補は、末尾の `PlayerStats` の節を参照。

## PlayerStats の移植（2026-11-23、移植の 5 段目）

`PlayerStats.cs`（442 行）を `src/game/playerStats.ts` へ移した。プレイヤーの戦闘状態（HP・ひるみ・ダウン・起き上がり・ゴッドモード・復帰）と、
被弾の入口 `receiveHit`。テストは合計 **305 件**（約 1 秒）、うち `PlayerStats` が 34 件。

- **Unity の `MonoBehaviour` が外へ触れていた所は、差し込み口にした**（移植の要点。ここが決まれば同じ方法で他のクラスも移せる）:

  | Unity | TypeScript |
  |---|---|
  | `Time.time` / `Time.deltaTime` | `update(dt)` で内部の `time` を進める |
  | `InputReader` / `PauseMenu` | `update(dt, { godPressed, moveSqrMagnitude, strugglePressed, paused })` |
  | `PlayerGrapple`（掴まれているか・拘束役） | `grapple = { isGrappled, captor }` |
  | `GroundMountAttack`（馬乗り中は起き上がれない） | `groundMount = { blocksGetUp, resetKnockdown() }` |
  | `CharacterAnimator`（起き上がりの再生） | `hasGetUpAnimator()`（true なら再生側が `beginGetUp` を呼ぶ） |
  | `PlayerMotor.LaunchBack` | `onLaunch(distance, height, direction)` |
  | `Transform` / `EnemyBrain` | `Attacker { position, brain }`、`position` / `forward` |
  | `GameLog` / `-statlog` / `-downlaunch` | `log`、`LaunchOptions`（`?statlog`、`?downlaunch=0.7`） |
  | `event Action<T>` | `Signal<T>`（`on()` が解除関数を返す） |

- **テスト**: Unity の PlayMode `DownRuntimeTests` は、シーンと描画を立てないと回せなかった。同じ挙動（軽い攻撃 9 発でダウン、
  後ろへ放物線、ダウン中はひるみが溜まらない、最後が背後なら前へ崩れて飛ばない、死亡 → 復帰、ゴッドモード）を状態機械に対して確かめる形にした。
  加えて、コードから期待値を出したもの: 怯み時間と猶予（0.35 秒）、起き上がり（0.8 秒）と起き上がり直後の 1 秒の猶予、馬乗り中は起き上がれない、
  掴まれている間は拘束役以外の一撃が 0.5 倍・ひるみが満ちても倒れない・腹ダメージが溜まる・拘束が解けたあとにだけ前へ崩れる。
- **壁の進行を `receiveHit` 経由に載せ替えて、前回の誤りが 2 つ見つかった**。Unity の `EnemyBrain.DoWallSplitPunch` を読み直したところ、
  - 壁の腹パンは**部位ダメージ（胴）を与えない**（`partDamage = 0`）。前回は胴へ腹ダメージを入れていた。腹ダメージは `heldBelly`（上限 100）として別に溜まる。
  - 二体目（拘束役以外）の一撃は `GrabbedDamageFromOthers` で **0.5 倍**に弱まる。前回は等倍で、HP の減りは 25 → 正しくは **20**（100 → 80）。
  - ひるみは 1 発ごとに `4 × 倍率` が溜まる（合計 25）。掴まれている間は上限に達しても倒れない。
  この 2 点は、テストが Unity と同じ経路を通るようになって初めて数値で確かめられた。HUD にひるみ・怯み・「倒れない（掴まれ中）」も出す。
- **まだ使っていないもの**: ゴッドモードと `resolveHeldBellyDown`（腹ダメージが満ちたら前へ崩れる。この 6 発では 62.5 で満ちない）。
  ダウン・起き上がりは次の「投げ捨て」で画面に出た。

## 投げ捨てと PlayerMotor の移植（2026-11-23、移植の 6 段目）

壁拘束の最後（猶予 → 引き上げ → 投げ捨て → ダウン → 起き上がり）と、投げ飛ばしに必要な `PlayerMotor` を移した。
画面では、6 発のあと彼女が投げ飛ばされて倒れ、起き上がって、最初から繰り返す（`?loop`）。テストは合計 **327 件**（約 1 秒）。

- **`src/game/playerMotor.ts`（新規、`PlayerMotor.cs` の移植）**: 横移動（加速・ベルトの向き・左右の限界）、重力、ノックバック、
  `launchBack`（放物線）、レーン（z の固定と上書き）。`CharacterController` は使わず、床だけの運動学にした（当たり判定は元々カプセルと数回のキャストだけ）。
  テスト 12 件。踏み込み（Lunge）は、足の位置のログ（リグ）と絡むので姿勢側と一緒に移す。
- **`WallSequence` の続き**（Unity の `TickWallToss` / `Fail` / `EndWallPin`）:
  - 6 発のあと 1.5 秒の猶予（Y 字のまま）→ 二人がかりを終えて引き上げ 0.26 秒（壁から 0.10m 手前へ）→ 拘束を解き、腹ダメージを捨てて
    `stats.forceDown`（飛距離 1.7m・最高 0.95m、前へ崩れるかは 50%、**前へ崩れても飛ばす**）→ ダウン 2.0 秒 → 起き上がり 0.8 秒。
  - 投げる向きは元いた向き（アリーナの内側）。飛んでいる間に z を壁際からレーンへ 0.34 秒で戻す（SmoothStep）。
  - 彼女の位置は、壁の間は段階から、投げ捨てからは `PlayerMotor` が決める（持ち主は `WallSequence`）。
  - テスト 14 件追加（猶予・引き上げ・投げ捨ての順と秒数、拘束が解けて腹ダメージが消えること、放物線の高さと滞空、z の戻り、
    起き上がり入力がなければ倒れたままであること、やり直し）。
- **分かったこと**: Unity の `ThrowFlightSeconds = 0.62` は着地音を鳴らすまでの待ちとして置いた定数で、重力から決まる実際の滞空は
  `2·√(2·22·0.95)/22 ≈ 0.59` 秒。少し長めに取ってある。
- **画面（`main.ts`）**:
  - 引き上げで両手が胸の前（投げる向き側）へ下りる（Unity の `SolveOverheadArms` の `TossWindup`）。壁を離れたら腕は 0.25 秒で抜ける。
  - 倒れる姿勢は**簡易版**: 体全体を足元の軸で寝かせるだけ（後ろなら仰向け、前ならうつ伏せ）。Unity の `PoseDown`（約 700 行）の関節ごとの崩れ方・
    手を床につく・起き上がりの動きは未移植。倒れている間は目を閉じる。
  - カメラ: 壁の間は動かさず、離れたら彼女を横へ追う（Unity の BeltMode）。倒れたら見る高さを腰（`Camera.DownPivotHeight`）へ下げ、
    `DownBlendSeconds` かけて切り替える。**この試作のカメラは Unity より近い（約 2.5m、Unity は 5.2m）ので、`DownDistanceScale` 0.85（寄る）のままでは
    うつ伏せの体がカメラの下に入って画面から消えた**（可視率 0%）。寝た体の中心を見て 1.7 倍に引く形に変え、前後どちらに倒れても画面に収まる。
  - 投げ捨ての瞬間は、重い一撃と同じ揺れとヒットストップ（`Feel`）。
- **撮って直したこと（実行時の誤り）**: `applyCamera()` が `smooth` の定義より前に呼ばれて、ページが真っ白になった。型チェックでは検出できない種類の誤りで、
  ブラウザのコンソールで見つかった。
- **ブラウザの注意**: Claude のブラウザ枠が画面の裏に回ると、`requestAnimationFrame` が 2.5Hz まで間引かれる（中身が空の rAF でも同じ）。
  コードの遅さではない（描画 1 回は GPU を待たせても約 10ms）。実時間の確認ができないときは、`spike.advance()` で固定ステップを回せばよい。

次の候補（全移植の続き。大きい順）:
- `CharacterAnimator`（姿勢、`Rig/` 約 7,700 行）。いま `main.ts` に簡易版で書いている立ち姿・折れ・ずり落ち・倒れを、Unity の姿勢コードの移植に置き換える。
  生ボーンへの切り替えと、座標系の変換（x 反転・`Cross` の符号・`AngleAxis` の角度）が最初の関門。
- `EnemyBrain`（AI・攻撃選択、約 3,200 行）と `EnemyFigure`（`AI/`）。敵の歩き・攻撃・掴みが、今は作り物のまま（二体目の到着は補間）。
- `Feel/`（約 8,800 行）: カメラワーク（`CameraDirector`・`HeldBellyPunchDirector`）、ヒットストップ、音。
- `PlayerGrapple` の残り（膝蹴りの段階・猶予中の連打脱出・3 人がかり）。連打脱出を入れると、入力（`InputReader`）の移植も要る。
- UI（`MatchHud` / `PauseMenu` / `TitleGate`、約 1,400 行）。HTML のほうが楽。

## 姿勢の移植 1 段目: 座標系の方針と ProceduralRig（2026-11-23）

`Rig/`（約 7,700 行）のうち、土台の `ProceduralRig.cs`（1,133 行）を `src/rig/proceduralRig.ts` へ移した。テストは合計 **377 件**（約 1.5 秒）。

```powershell
node tools/extract-humanoid.mjs   # public/mio_v1.vrm → tests/fixtures/mio-humanoid.json（骨の初期位置と親子、6KB）
```

- **座標系の方針（全移植の最大の関門に決着）**: Unity の姿勢コードは「Unity 空間の数値」のまま移し、**骨を読み書きする境界だけで x を反転**する。
  - 位置は (x, y, z) ⇄ (−x, y, z)、回転は (x, y, z, w) ⇄ (x, −y, −z, w)（x 軸を鏡にした反射での共役）。
  - 四元数の積・`AngleAxis`・`Cross`・`LookRotation` の「式」は左手系・右手系で同じなので、数値の計算は three.js のものをそのまま使える。
  - VRM は Unity でも three.js でも +Z を向く。違うのは左右だけ（Unity の彼女の右 = +X、three.js では −X）で、境界の反転で吸収する。
  - これで `Cross` の符号、`Dot(palm, up) > 0` の判定、`transform.right` を前提にした軸が、Unity と同じ結果になる。
    前回までは右手系の側で定数を読み替えていた（`right = (−1, 0, 0)` など）。今後の姿勢コードは読み替えなしで逐語訳できる。
- **`src/unity/math.ts`**: Unity の `Vector3` / `Quaternion` / `Mathf` のうち姿勢が使う関数（`SignedAngle`・`ProjectOnPlane`・`Reflect`・
  `Euler`（Z → X → Y の順）・`LookRotation`・`FromToRotation`・`Slerp`・`RotateTowards` 等）。
- **`src/unity/transform.ts`**: `UnityEngine.Transform` 相当の `UTransform`。three.js の `Object3D` を Unity 空間で読み書きする
  （`position`・`rotation`・`localRotation`・`forward`/`right`/`up`・`InverseTransformPoint` など）。同じ `Object3D` には同じ `UTransform` を返すので、
  `Dictionary<Transform, …>` のキーに使える。
- **`src/rig/humanBones.ts`**: Unity の `HumanBodyBones` と VRM 1.0 のボーン名の対応。**親指だけ名前が違う**（Unity は Proximal / Intermediate / Distal、
  VRM 1.0 は Metacarpal / Proximal / Distal）ので、3 関節を同じ順に対応させた。
- **`ProceduralRig`**: 取り込み（足・つま先・指・初期姿勢・脚の長さ・肘の蝶番・曲げる軸）、`aim`、`solveTwoBone`、`solveLeg`、`raiseHeel`、`pitchFoot`、
  `setArm`、指の握り（`curlFingers`・親指と指の寄せ）、`alignPalm`、`reflectRightWristToLeft`、`blendLegsToRest`/`Crouch`、`layBody`、`bendTorso`、`turnHead`、
  スナップショットのブレンド。**軸を決め打ちにせず初期姿勢の形から求める作り**なので、Unity の生ボーンでも three-vrm の正規化ボーンでも同じに動く。
- **テスト（互換層 17 件、`ProceduralRig` 33 件）**: 実モデルの T ポーズの骨格で確かめる（WebGL なし）。左の足は Unity 空間で −X・右は +X、
  掌の法線は左右とも下向き、握ると指先が手首へ寄る（左右とも）、毎フレーム同じ値で呼んでも閉じ続けない、掌を面へ向けて指を整える、
  しゃがみで膝が前へ曲がる、仰向け・うつ伏せ（`layBody` の符号）、体が回っていても真後ろへ倒れる、など。
  **変異テスト**として鏡像の反転をわざと外すと、左右の向きに依存する 5 件が落ちる（残りは、結果で符号を選ぶ作りなので影響しない）。
- **画面への接続**: 壁拘束の腕（2 ボーン IK）・掌を壁へ向ける処理・指の開き（`Lerp(0.55, 0.10, adhere)`）を、自前の式から `ProceduralRig` に置き換えた。
  見た目は以前と同じ（掌が壁へ向き、指先が壁に届く手前で止まる）。自前の IK（`ik.ts` の `solveTwoBone`/`aim`）は削除した。
- **Unity との違い（意図したもの）**: 指の先（`TipPosition`）は、末節に子ボーンが無ければ末節の位置を使う（正規化ボーンには指先の端ボーンが無い）。

次の候補（姿勢の続き。`Rig/` の残り約 6,600 行）:
1. `CharacterAnimator.cs` / `State` / `Pose`（立ち・歩き、368 行）/ `ApplyPose`（290 行）/ `LateUpdate`（369 行）。
   姿勢が `PlayerCombat`・`PlayerGrapple`（壁の重み・拘束の種類）・`PlayerMotor` を読むので、読むものだけの小さなインターフェースを先に決める。
2. `PoseDown`（553 行、倒れる・起き上がる）と `PoseStagger`（230 行）→ いま画面の簡易版（体ごと寝かせる）を置き換える。
3. `PoseGrabbed`（802 行、拘束中の姿勢）・`HeldPunch`（433 行、腹パン・顔パンの折れ）・`OverheadArms`（190 行、壁の腕の本体）。
4. `PoseAttack`・`Reaction`・`MountRoll`・`Hauled`・`Lifecycle`、`JointRom*` / `BodyOverlap*` の監視（実機の骨から可動域・重なりを測る）。

## 姿勢の移植 2 段目: CharacterAnimator の本体（2026-11-23）

`CharacterAnimator` の本体（状態機械・立ち・ガード・歩き・出力）を `src/rig/characterAnimator.ts`（約 800 行）と `src/rig/poseValues.ts` へ移した。
テストは合計 **406 件**（約 2 秒）。画面では `?lab` で、移植した姿勢だけを実モデルで動かせる。

- **移したもの**
  - 状態機械: Idle / Walk / Stagger / Down / Attack / Guard / GetUp / Grabbed の遷移（`LateUpdate`）、状態が変わった瞬間のスナップショットと寄せ（状態ごとの秒数も Unity の値）、
    ヒットストップ中も当たり・ダウンの姿勢だけ進めること、引きずり起こしを振りほどいた直後の起き上がり、掴みの種類が変わった瞬間の寄せ。
  - 姿勢: 立ち（呼吸・体重移動・半身・突き放し）、ガード、歩き（位相・歩幅・足音・横歩き）、壁の反り（`WallPinWeight` の重みで重ねる）。
  - 出力（`ApplyPoseToRig`）: 腰・体幹・頭、腕の向きの変換（`ArmDirection`: 肩の面へ追従、左右はモデルの骨から求める）、握り、脚の IK（足を動かす必要が無いときは掛けない）、
    かかと上げ、倒れ（足を倒れるぶん打ち消して置く）、うつ伏せの腕（手をつく・起き上がりで床を押す）、突き飛ばされた瞬間の踏ん張り、踏み込みで足を残す。
  - 反応: 被弾・怯み・復帰・振りほどき・攻撃開始、殴ってきた相手への向き直り、顔を殴られたときの首の弾き（カメラ側へ）、オートエイム、倒れの着地の通知。
- **外への読み口（読むものだけのインターフェース）**: `GrappleView`（掴み）・`MotorView`（踏み込み・向き）・`CombatView`（攻撃中）・`PlayerStats`（移植済み）。
  Unity の `MonoBehaviour` の `GetComponent` は、コンストラクタへの引数にした。時間は `lateUpdate({ time, deltaTime, hitStopActive })` で渡す。
- **移植で見つかった抜け（テストで）**: Unity の `PlayerStats` は、起き上がりの再生（アニメータ）があるあいだは自分で起き上がりを始めず、アニメータの `BeginGetUp` を待つ
  （`animator.Rig.Ready` を見る）。この接続（`stats.hasGetUpAnimator`）を張っていなかったので、アニメータがあるのにダウンから起き上がらなかった。
- **未移植（暫定の立ち姿で代用。`usedFallbackPose` に状態が残り、`?lab` の HUD に「暫定の立ち姿」と出る）**: `PoseStagger`・`PoseDown`・`PoseGetUp`・`PoseAttack`・`PoseGrabbed`、
  HeldPunch（腹パン・顔パンの折れ・グロッキー・顔トドメの崩れ）、Hauled / MountRoll、OverheadArms（`onSolveOverheadArms` で差し込む口はある）、UpdateDreadLook。
- **テスト（`tests/rig/characterAnimator.test.ts`、29 件）**: 構え（足は左が前・右が後ろ、腰が 8.5cm 沈む、呼吸で上下）、**腕の左右**（左腕は Unity の −X、右は +X。体が回っても付いてくる）、
  状態機械（歩き → 止まる、攻撃、被弾 → 怯み 0.2 秒、9 発でダウン → もがいて起き上がり → 構え、HP 0、掴まれる → 解ける、掴まれ中の被弾は怯まない）、
  着地の通知（0.8 秒で 1 回だけ）、向き直り、顔の弾き（カメラ側へ。背後からは弾かない）、歩き（足音が左右交互、速さから歩幅、足が 1 歩の幅を行き来する、横歩き）、
  ガード、壁の反り、突き飛ばし、踏み込み。
- **画面（`?lab`）**: 立ち・歩き・被弾を実モデルで確かめる（W 歩く / H 軽打 / B 強打 / F 顔 / K 9 発 / R 戻す）。実測 1.60m/s で歩き、軽打で HP 100 → 92・怯み 0.20 秒、
  9 発でダウン（1.2 秒 = 2.0 − 0.8）→ 自動で起き上がり → 立ち。撮影は `shots/lab-stance.jpg` / `lab-walk.jpg`。`spike.lab()` で状態を読める。

次の候補（姿勢の続き。`Rig/` の残り約 5,800 行）:
1. `PoseDown`（553 行）・`PoseStagger`（230 行）・`PoseGetUp`: 暫定の立ち姿を置き換える。倒れ・怯み・起き上がりが本物になり、`?lab` の K で見える。
2. `PoseGrabbed`（802 行）・`HeldPunch`（433 行）・`OverheadArms`（190 行）: 拘束中の姿勢と腹パン・顔パンの折れ。いま画面の壁拘束は `main.ts` の簡易な姿勢なので、これで置き換える。
3. `PoseAttack`（301 行）・`MountRoll`・`Hauled`、`JointRom*` / `BodyOverlap*` の監視。

## 姿勢の移植 3 段目: 怯み・倒れ・起き上がり（2026-11-23）

`PoseStagger`（230 行）と `PoseDown`（553 行。倒れ・着地の衝撃・起き上がり）を `CharacterAnimator` へ移した。暫定の立ち姿は、Grabbed / Attack だけになった。
テストは合計 **424 件**（約 2.5 秒）。`?lab` の K（仰向け）と J（背後から 9 発 = うつ伏せ）で実モデルで見られる。

- **怯み**: 30ms で当たりの形へ入り、強さごと（軽 / 中 / 重）の減衰と揺れで戻る。殴られた場所で崩れ方が変わる（腹: 「く」の字に折れて腹を抱える、顔: 頭が先に振られ、胸が 30ms 遅れて付き、顔はカメラ側へ弾かれる）。
  背後からは前へ折れ、横からはその側へねじれる。
- **倒れ（仰向け）**: 足首を支点に腰が弧を描いて倒れ、足は山なりに浮く。0.95 秒で倒れきる（吹き飛ばされるときは空中を傾けず、着地してから水平）。着地の跳ね返り・頭の揺れ・腕の叩きつけ、倒れきったあとの浅い息、片膝を立てる。
- **倒れ（うつ伏せ）**: 膝が抜けて前へ倒れ、片腕は頭の先へ・もう片腕は肘を張る。顔は横へ逃がす。
- **起き上がり**: 仰向けは、手をついて押す → 上体を起こす → 沈んでから立つ → よろける。うつ伏せは、両手を頭の横について押す → 片膝 → 立つ。最後は構えの数値へ着地する（切り替わりで跳ねない）。
- **テスト（`tests/rig/poseDown.test.ts`、18 件）**: 腹を打たれると上体が折れ、顔を打たれると頭がカメラ側へ振れる、重い一撃ほど長い、背後・横からの崩れ方、仰向け・うつ伏せで頭が後ろ・前へ、倒れる途中に足が浮く、腰は床下（0.11m）へ潜らない、
  空中は傾けず着地後に水平、着地の衝撃、起き上がりの終わりが構えと繋がる、頭の高さが上がる、`u` を直接与えた曲線。
  テストで見つかった食い違いは、閾値が実測より厳しすぎただけ（背後ヒットの前折れは約 +8 度、空中と着地後の頭の位置の差は約 0.12m）。
- **`?lab` のカメラ**: 倒れているあいだは寝た体の中心へ寄せる（後ろへ倒れるなら背中側、前へ崩れるなら正面側）。`spike.lab()` で状態を読める。

次の候補（姿勢の残りは約 4,900 行）: `PoseGrabbed`（802 行）・`HeldPunch`（433 行）・`OverheadArms`（190 行）、`PoseAttack`（301 行）、`MountRoll`（472 行）・`Hauled`（159 行）、`JointRom*` / `BodyOverlap*` の監視。

## 姿勢の移植 4 段目: 攻撃（2026-11-23）

`PoseAttack`（301 行）を `CharacterAnimator` へ移した。暫定の立ち姿は、Grabbed だけになった。テストは合計 **433 件**。`?lab` の A（弱）/ X（強）/ Z（崩し）で見られる。

- **姿勢**: 振りかぶり（c）→ 打ち込み（p、ease-out で鞭のように）→ 戻しの 3 段。攻撃データ（発生・持続・硬直・種類）から時刻を決め、伸びに最低 60ms を使う。
  上体は腕より 12ms 先行する。伸びきったあとの行き過ぎ（follow-through）、打っていない手を肩の横へ引く、弱 = ストレート / 強 = フック（威力 1.25）/ 崩し = 掌底（1.45）の形、
  2 段目（`ComboStep = 1`）は左右反転して左で打つ、相手が近いと拳の止まる位置を手前へ寄せる、後ろ足のかかと（44° × p × 威力）と前足への体重移動（腰を前へ送り沈める）。
- **読み口**: `CombatView` に `currentAttack` と `aimDistance` を足した。攻撃データが無いときは `AttackOverride`（プレビュー用）、それも無ければ既定（弱・0.30 秒）。
- **Unity の `Mathf.SmoothStep(from, to, t)` は「値を from → to へ滑らかに動かす」関数**（t を再マップする関数ではない）。戻りの `SmoothStep(0.15, 1, u)` は、
  戻りの開始で p が 1 → 0.85 へ小さく段差を付ける（follow-through が補う）。移植した `Mathf.smoothStep` は Unity と同じ式で、テストで固定した。
- **足の向きの観察（Unity と照合できていない点）**: 構えの後ろ足は、すねの傾きに引かれて足先が下へ約 30° 傾く（足首→つま先が短いリグなので）。攻撃の踏み込みではさらに傾き、
  `RaiseHeel` の +44° は「足首を持ち上げる」向きにならず、足先を持ち上げる向きに働くことがある。式の移植は逐語なので同じ幾何だが、Unity の実機のかかとの見え方とは未照合
  （`?lab` の弱攻撃で、後ろ足のかかとは上がって見える）。気になれば Unity の `wallpin` / 攻撃の撮影と並べて確認する。
- **テスト（`tests/rig/poseAttack.test.ts`、9 件）**: 攻撃中は Attack で暫定の姿勢ではない、当たりの瞬間に腕が伸びきる、振りかぶりでは引いている、戻りの終わりに構えへ帰る、強は弱より体を回して沈む、
  足首ピッチ（弱 44° / 強 55°。戻りの始まりは 0.85 倍）、2 段目は左右反転、近いと拳が手前で止まる、攻撃データが無いときの既定。

次の候補（姿勢の残りは約 4,600 行）: `PoseGrabbed`（802 行）・`HeldPunch`（433 行）・`OverheadArms`（190 行）、`MountRoll`（472 行）・`Hauled`（159 行）、`JointRom*` / `BodyOverlap*` の監視。

## 姿勢の移植 5 段目: 拘束（Grabbed）と拘束中の被弾（2026-11-23）

`PoseGrabbed`（802 行）と `HeldPunch`（433 行）を移した。**暫定の立ち姿は無くなった**（`usedFallbackPose` は未知の状態でだけ残る）。テストは合計 **456 件**。`?lab` の G / V / U / O で拘束、N / Y / M / I で被弾を見られる（相手は出さず、姿勢だけ）。

- **構成**: 被弾の状態（腹パン・顔パンの折れ、グロッキー、抱え上げ、投げの崩れ、殴りに来る敵を見る視線）は `src/rig/heldPunch.ts` の `HeldPunchState` に寄せた（Unity ではアニメータのフィールド）。
  姿勢の式は `src/rig/poseGrabbed.ts`（`poseGrabbed(host)` と `poseFinisherBuckle`）。アニメータは `GrabbedHost` を実装し、姿勢側は private に触らない。
- **姿勢（種類別）**: 後ろ = 羽交い締め（肘が真横へ開き、前腕は垂れ、顎が引ける。もがきで前へ投げ出す）／正面 = 押さえつけ（腰 −0.18、顔は上げて相手を見る）／ベアハッグ（抱え上げで腰と足が浮く）／
  足取り（左足を後ろへ持ち上げ、カメラ側へ振り返る）／壁の運搬（Throw・Slam・ずり落ち・TossWindup/Air/Land）／突き飛ばし（受け止められたら膝を折る、右足を先に置いて左足が追いつく）／引き起こし直後の拘束（腕を下ろしたまま）。
- **被弾の重なり**: 腹パン（く の字 → 二段折れ → 拘束役が脇を引き上げて腹を突き出す）、顔パン（頭が先行して振れ、胸が遅れて付く → 歯を食いしばって踏ん張る）、
  最終打のグロッキー（項垂れて脱力）、決めの抱え上げ、膝（体幹 53°・首 −67°）、二体がかり／3 人がかりの腹パン・顔パン、顔トドメ回避の崩れ（Buckle）。
- **GrappleView の拡張**: 姿勢が読む値を省略可で足した（`strugglePulse` `kneePulse` `liftPulse` `wallPhase` `wallEntrantPosition` …）。省略すれば 0 / なしなので、既存の呼び出しは変わらない。
  `PunchDirectorView`（腹パン・顔パンの指揮者）は、まだ実装が無いので `?lab` では null。
- **はまりかけた点**: テストで `{ ...base, get x() {…} }` と書くと **spread がゲッターをその場で評価して値を固定する**（膝・抱え上げ・ずり落ちが動かないように見えた）。`Object.defineProperties` で渡す。
  `C#` の `pose.ArmLUpper = pose.ArmRUpper = new Vector3(…)` は構造体コピーなので、`THREE.Vector3` では **左右を別々に作る**（共有すると片方の加算がもう片方へ移る）。
- **確認**: `shots/grabbed-back.jpg`（羽交い締め）・`grabbed-belly.jpg`（腹パンの折れ）・`grabbed-pin.jpg`（押さえつけ）・`grabbed-knee.jpg`（膝）・`grabbed-bearhug.jpg`。画で読めることまでは見た。
  **Unity の `wallpin` / `frontpin` 撮影との並べ比較はまだ**。

### 姿勢の移植 6 段目: 壁の腕 IK（OverheadArms、2026-11-23）

`OverheadArms`（190 行）を `src/rig/overheadArms.ts` へ移し、**`main.ts` の手書きの壁の腕を置き換えた**（Unity 空間の式を逐語で。手書き版は three.js 空間で近似していた）。テストは合計 **464 件**。

- **中身**: 両手首を頭の上へ → 貼り付く重みで壁の表面（手のひら 1 枚ぶん = 0.075m）へ。壁の手首は world 固定（体がもがいても腕だけが伸び縮み）。Y 字で左右 ±0.48m・正面へ、3 人がかりで腕がだらんと下がる、投げ捨ての引き上げで胸の前へ、
  貼り付いた掌は壁へ向け、手首を軸に指先を 12° 寄せる、指は貼り付くと開く（0.55 → 0.10）。肘は外へ開き少し後ろへ（前へ出すと顔が隠れる）。
- **口**: `GrappleView` に `wallAdhereWeight` `wallSplitWeightR` `hasWallFace` `wallPinNormal` `wallFaceZ` `wallTossLower` を足した。アニメータは `isWallPin && wallRestraintWeight > 0` の間、自動でこの IK を呼ぶ（外から差し替えも可）。
  手首と壁の距離は `WallHandGap.value`（0.03〜0.15、Unity の `-wallhandgap`）。
- **テスト（`tests/rig/overheadArms.test.ts`、8 件）**: 貼り付いた手首が「高さ 1.62・壁から 0.075m・左右 ±0.08」に着く、距離の変更に追従、壁でない／重み 0 なら掛からない、Y 字で正面へ出る・右が先に広がる、3 人がかりで下がる、投げ捨てで胸の前へ。
- **はまりかけた点**: 最初はテストの壁を彼女の**前**に置いたら手が届かず 4 件落ちた。腕は上腕 0.22 + 前腕 0.21m しか無く、壁は背中側（−Z、手首は頭の上から後ろへ回す）。実物と同じ置き方に直したら通った。
- **確認**: `shots/overhead-held.jpg`（頭上固定）・`overhead-split.jpg`（Y 字）。置き換え前と見た目が変わっていないことを画で見た。

### 姿勢の移植 7 段目: 引きずり起こし（Hauled、2026-11-23）

`Hauled`（159 行）を `src/rig/hauled.ts` へ移した。テストは合計 **474 件**。

- **`poseHauled`**: 起き上がりの曲線（`PoseGetUp`）を土台に、横へ転がらず真っ直ぐ起こされる（`LaySide = 0`）。腕は脇の下の前腕に押し上げられて垂れる（二の腕が横へ開く）。
  引き上げ途中は足が遅れ、立つ直前に膝がふらつく。ぐいっと引かれた瞬間は頭が後ろへ残る（−12°）。連打のもがきで肩と首が振れる。
- **うつ伏せの腕**（`proneHauledArmDirections`）: 床へ伸ばした腕から、持ち上がると体の脇へ垂れる。方向は世界の向きで、体を回した後に `placeProneArms` が置く。
- **`applyHaulDaze`**: 引き起こしから直接入った拘束の間、腕を下ろし（0.85）、上体 12°・首 14° へ寄せる。`beginHaulDaze(seconds)` で期限を与える。`lerpPose` も移した。
- **口**: `AnimatorDeps.haul`（`HaulView`: `posesHer` `lift` `grabbedLeftSide` `yank` `strugglePulse`）。Unity の `GroundHaulUp`（Feel/）は未移植なので、型だけ受ける。null を返す間は通常のダウン。
- **変わった既存テスト**: 引き起こし直後の拘束（Dazed）の上体角は、`ApplyPose` が `HaulDaze` を重ねるので 8° → 10.4°、首 2° → 9.2° になる（Unity の式どおり。前回は重ね忘れていた）。

### 姿勢の移植 8 段目: 馬乗りの反応とロール（MountRoll、2026-11-23）

`MountRoll`（472 行）を `src/rig/mountRoll.ts` へ移した。テストは合計 **485 件**。これで `CharacterAnimator` の姿勢の本体は、監視（`JointRom*` / `BodyOverlap*`）を除いて移植済み。

- **馬乗りされた彼女の反応**（`applyGroundMountReaction`）: 拳の当たった側を追って胸が回り、腰がずれる。頭は頬を向けて反動で振れ、怯えている間は攻撃者へ顔を向ける（42° まで、わずかに震える）。
  膝は反動で曲がり、足先は床に残す。守りの腕は「右腕を左側の反応で組み、その解を左へ映す」→ 右腕を組み直す。手は耳の横（顔の高さ）へ。万歳に見えないよう頭の上へは置かない。
- **うつ伏せからのロール**（`applyProneMountRoll`）: 掴まれた肩が先に返り、腰と脚は別々の位相で付いてくる。位相差は `MaxRollTwist`（0.26）までに抑えて体幹のひねりを可動域へ収める。
  腕は「肩から固定距離」で置いて向きだけを回す（座標を Lerp すると肘が畳み切られる）。向きと距離を別々に補間する `blendRollArm`、床より下へ行かない `armGoalAboveFloor`、仰向けへ返る途中で肩が 180° を超えないようにする `keepRollArmInFront`。
- **口**: `AnimatorDeps.mount`（`MountView`。`GroundMountAttack` の読み取り口）。Unity の `MountBlocksGetUp` の間だけ値を返す。Down 状態のときだけ姿勢の後に重ねる。`GroundMountAttack`（Feel/）は未移植。
- **テスト**（`tests/rig/mountRoll.test.ts`、11 件）: 怯え 0 で何もしない、胸と腰・頭・膝の反動、守りの腕が頭の横、ロール全域で数値が壊れない、幾何の部品（鏡映・距離そろえ・床より上・補間の端・胸の真上止め）。
- **未確認**: 画（`?lab`）では見ていない。馬乗りの敵と `GroundMountAttack` が無いので、いまは数値の検査だけ。

### 姿勢の移植 9 段目: 関節可動域と体の重なりの診断（JointRomProbe / BodyOverlapProbe、2026-11-23）

`JointRomProbe`（569 行）と `BodyOverlapProbe`（128 行）を `src/rig/jointProbe.ts` へ移した。テストは合計 **501 件**。移植した姿勢の**検証の道具**として使える。
`RyonaCore` の `JointRom` / `BodyOverlap`（移植済み）に、骨の Transform から測った値を渡す部分。`JointRomWatch` / `JointRomMonitor` / `BodyOverlapWatch`（Unity の MonoBehaviour でログへ流す層）は、見た目も判定も変えないので移していない。

- **関節**: 体幹・首は「親の動きを差し引いた、初期姿勢からの差」を、ひねり（上軸まわり）→ 残りの曲げ（前後・左右）に分けて測る（オイラー角だと深い前屈でひねりや左右が化ける）。
  肘・膝は 0° = まっすぐ、蝶番軸（初期姿勢から求めて上腕・腿のローカルに落とす）でそろっているときだけ逆方向を判定。股関節・肩は体の（右・上・前）へ落として atan2 / asin で測る（腕が真横に近いときは肩の前後を測らない、後ろ寄りに上げた腕の折り返しを 180° 超へ戻す）。
- **重なり**: 骨格から部位カプセル 10 本（胴・頭・二の腕・前腕・太もも・すね）を作り、2 キャラクターを総当たりで測る。身長は骨の長さの合計から推定（1.2〜2.3m）。
- **成果**: 移植した姿勢を一巡して測ったところ、**弱攻撃・強攻撃・羽交い締め + 腹パン・最終打（グロッキー）・押さえつけ + 膝・ベアハッグ・足取りの全部で、すべての関節が人体の可動域内**（構えも）。
  Unity の式の移植が、見た目だけでなく可動域でも破綻していない確認になる。これを `tests/rig/jointProbe.test.ts` の回帰テストにした（姿勢の式を変えて可動域を超えたら落ちる）。
- **部品のテスト**: `bendAngles`（前後 30° / ひねり 40° / 左右の符号、深い前屈 + ひねりで左右が 180° に化けない）、`twistDegrees` / `wrapDegrees` / `planarAngle`、カプセル 10 本、重なりの検出。
- **未移植**: 敵（`EnemyFigure`）の骨格から組む経路。敵を移すときに足す。

### 画面への接続 2: 壁の場面を移植したアニメータで動かす（`?animpose`、2026-11-23）

壁の場面（`http://localhost:5179/?animpose`）の**体の姿勢**を、手書きの膝・背骨（`poseBody`）の代わりに `CharacterAnimator` で組めるようにした。既定は従来の手書き版のまま（`?animpose` を付けたときだけ切り替わる）。

- **配線**: 状態は `PlayerStats`（ダウン・起き上がり）と `GrappleView`（壁の拘束）から決まる。`GrappleView` は `GrappleSession` を読む（`isGrappled = isWall` / `isWallTransition` / `wallPhase` / `wallPhaseProgress` /
  `wallSlideWeight` / `wallPinWeight` / Y 字の左右 / 3 人がかり）。壁の手首は移植済みの `OverheadArms` が自動で解く。腹パンの折れは `WallHit` から `playHeldBellyPunch`（重さ・疲労・戻りの長さ）。
  ヒットストップ中は `deltaTime = 0` で渡し、当たり・ダウンの姿勢だけ進める。
- **動くことを確認した範囲**: 掴み → 引き上げ → 叩きつけ → ずり落ち → 手首固定（頭上）→ Y 字（二人がかり）→ 腹パン 6 発 → 猶予 → 投げ捨て → ダウン（`lying = 1`）→ 起き上がり → 完了まで、30 秒分を例外なく通した。
  画は `shots/animpose-split.jpg`（Y 字）・`shots/animpose-belly.jpg`（腹パンの折れ）。
- **まだ見ていない**: 手書き版との並べ比較（折れの深さ・ずり落ちの形・倒れる姿勢の違い）。ダウン〜起き上がりの画。`WallEntranceLook`（二人目へ振り向く）と顔パンは `GrappleView` に繋いでいない。
  確認が済んだら既定を `?animpose` 側へ切り替え、手書きの `poseBody` / `applyLying` / `solveOverheadArms` の手書き部分を消す。

### ゲーム側 7 段目: 掴まれた状態（PlayerGrapple の核、2026-11-23）

`PlayerGrapple`（921 行の本体 + Hold / Escape / Release / BearHug の 463 行）の核を `src/game/playerGrapple.ts` へ移した。テストは合計 **527 件**（`tests/game/playerGrapple.test.ts` に 26 件）。
Unity の `MonoBehaviour` への依存（敵・手首ロック・音・モーター・壁）は、注入するインターフェースと `hooks` に寄せた。`GrappleSession`（移植済み）を `session` として持つ。

- **掴まれる**（`begin` / `beginContact` / `beginPull`）: 拘束中・死亡中・手首ロックの猶予中は拒む。腕の損傷（最大 ×1.25）と手首ロックの罰を必要入力数へ。種類ごとの制限時間（後ろ ∞ / 押さえつけ / ベアハッグ / 足取りは config）。
  引き寄せは種類ごとの間合い（`BackGrabStandoff` `GrabStandoff` `BearHugStandoff` `AnkleStandoff`）。正面の拘束は相手の方を向かせる。壁は位置を壁の段階に任せる。
- **もがく・解ける**: `struggle`（必要回数で `escape`: 掴んでいた側がよろけ、解除時刻を残して連打が攻撃に化けないようにする）、抑制（腹パン演出中は数えない）、時間切れ `fail`（足取りは前へ転ぶ、周りの敵に追撃を待たせる、
  壁で Held のままなら投げ捨てへ）、罰なしの `release`（実際に解けたときだけ解除時刻を進める）。相手が倒れる・彼女が倒れると自動で解放。
- **正面の猶予**（`frontEscapeRemaining` / `frontEscapePoseWeight` / `frontEscapeEffort`）、**膝蹴り**（`kickKnee`: 0.18 秒保って 4/秒で減衰、`kneeResetLift` / `kneeExhaustion`）、
  **ベアハッグ**（Rest → Pull 0.12s → Contact 0.10s → Release 0.30s の周期。密着の瞬間だけダメージ、体を相手へ寄せ、引き寄せの勢い `pullPulse` は中盤で最大、抱え上げ `liftPulse`）。
- **壁の見た目の重み**（`wallPinWeight`: Slam 以降で上がり 0.25 秒で抜ける / `wallAdhereWeight`: Held で 0.40 秒）と、Y 字の重みの更新（`session.tickSplitWeight`）。壁の移動中・投げ捨ての毎フレームは `hooks.tickWallTransition` / `tickWallToss` へ渡す。
- **画面との関係**: これは `GrappleView`（姿勢が読む）の元になる状態。いまの壁の場面は `WallSequence` が同じ値を持っているので、まだ繋ぎ替えていない。

### ゲーム側 8 段目: 引き渡し（PlayerGrapple.HandOff、2026-11-23）

`PlayerGrapple.HandOff`（335 行）を `PlayerGrapple`（`src/game/playerGrapple.ts`）へ足した。テストは合計 **541 件**（`tests/game/playerGrappleHandOff.test.ts` に 14 件）。
Unity ではコルーチン（`Shove` / `ReceiveFromPin`）だったものを、**毎フレーム進める状態**にした（接触待ち → 飛ばされる → 受け止められる の 3 相、受け渡しの待機）。向きは yaw（ラジアン）で持つ。

- **即座の引き渡し**（`handOff(next, kind)`）: 掴まれたまま相手だけが入れ替わり、もがきの進捗と制限時間はやり直し。解除時刻は更新しない（たらい回しの途中で攻撃入力にロックがかからないように）。壁の戻りを打ち切って、渡した先の前へ寄せる。
- **突き飛ばしと受け止め**（`handOff(next, kind, true)`）: 両者を 1.30 秒固定 → 送り手が背に手を付けるまで 0.13 秒その場で踏ん張る → 0.33 + 0.17 秒かけて飛ばされる（着地の割合 0.8、足が遅れて床を離れる `recoveryLift`）→ 受け手が受け止める
  （後ろ拘束 0.45 秒 / 正面 0.32 秒。受け手は接触の勢いで 0.16m まで退き、後ろ拘束では二人で 18° 回り込む `handOffTurn`）→ 受け手が拘束を引き継ぐ（ピンポン中は 0.65 秒、通常は制限時間 + 4 秒）。
  途中で受け手がよろける・倒れる、彼女が倒れる、送り手が押すのをやめると、罰なしで解放して固定と押し出し状態を戻す。
- **正面から後ろへの受け渡し**（`tryStartPinHandOff`）: 受け手が彼女の背中側（`BackGrabStandoff`）へ歩き、0.23 秒腕を取ると受け手だけの羽交い締めへ切り替わる。1.05 秒で打ち切る。待機中に拘束が解けたら受け手の固定を残さない。
- **姿勢への口**: `pushPulse` `pushDirection` `recoveryStep` `recoveryTravel` `recoveryLift` `recoveryPoseWeight` `handOffTurn` `recoveryDistance`。`GrappleView`（`poseHandOff`）が読む値と同じ名前。`ShoveLandingFraction` は姿勢と共有した。
- **Unity の挙動を残した点**: 突き渡しが途中で切れたとき、送り手の固定は `Release` 内の `EndShove` が送り手を手放した後なので解けない（Unity も同じ順序）。受け手の固定は解く。
- **敵の口**: `GrappleCaptor` に引き渡しで触る部分を省略可で足した（`lockForHandOff` `pushAway` `beginCatch` `takeOverHold` `place` など）。`EnemyBrain` を移すときに実装する。

### ゲーム側 9 段目: 壁の段階進行（PlayerGrapple.Wall、2026-11-23）

`PlayerGrapple.Wall`（876 行）を `src/game/wallDirector.ts` へ移した。テストは合計 **564 件**（`tests/game/wallDirector.test.ts` に 23 件）。**これで `PlayerGrapple` 一式（本体・引き渡し・壁）が揃った。**

- **コルーチンの置き換え**（`src/game/coroutines.ts`）: ジェネレータを 1 フレームに 1 歩ずつ進める。`start` は最初の yield まで即座に進め、`yield*` で別のコルーチンを待てる。
  `stop` は finally を走らせない（Unity の `StopCoroutine` と同じなので、呼び出し側が後始末を自分で呼ぶ）。これで Unity の `WallSequenceSteps` / `WallSplitRoutine` / `WallGang` / `WallGangStrike` を、構造そのままに書ける。
- **段階**: 掴み 0.22 → 引き上げ 0.46 → 投げ 0.30 → 叩きつけ 0.13 → ずり落ち 0.57 → 掴み直し 0.28 → 押さえ 0.52 → Held。位置と向きは段階から決まる（投げは弧、叩きつけ以降は壁際へ）。
  叩きつけで音（打撃＋のけぞり＋腹の声）と画面の揺れ。Held で拘束役が制限時間を引き継ぎ、進行が始まる。
- **進行**: 膝（拘束役の側が `onWallKneesFinished` で知らせる）→ 二体目を呼ぶ（0.40 秒の溜め → 歩き出す）→ 猶予 1.5 秒（10 入力）→ 二人がかり 6 発（アシストから交互。重さ 0.75 / 1.0 / 2.0、疲労で戻りが遅く折れが深い）→ 猶予（14 入力）→ 3 人目を選ぶ →
  3 人がかり 15 発（5 巡 × アシスト・拘束役・3 人目。巡 2・3 は同時。3 人目は蹴りだけ、締めは重く）→ 投げ捨て。二体目・3 人目が居なければ、その段を飛ばす。
- **投げ捨て**: 0.26 秒で壁から 0.10m 手前へ引き上げ → 解放（腹ダメージはここで消化しない）→ ダウン（飛ばす距離 1.7m・高さ 0.95m、前へ崩れても飛ばす）。滞空 0.62 秒のあとに着地音（掴み直されていたら鳴らさない）。
  壁からレーンへの戻りは 0.25 秒（投げ捨ては 0.34 秒）。
- **二体目の見た目**: 登場の溜め、右手首を掴まれた瞬間の「えっ？」（戸惑い・振り向き）、手の伸び（`wallAssistGrip`）。3 人がかりの持ち場（3 人目・拘束役）、膝の溜め・突き上げ・顔パンの踏み込み。
- **口**: 敵は `WallEnemy`（`beginWallAssist` `wallAssistReady` `doWallSplitPunch` など）、壁は `WallPinSite`、モーターは `WallMotor`、演出は `feel` / `animator` / `sfx` を注入する。
- **画面との関係**: いまの壁の場面は `WallSequence`（この進行の簡易版）がまだ担当している。`WallSequence` を `WallDirector` の上に載せ替えるのは、敵の側（`EnemyBrain` / `EnemyFigure`）を移すときに一緒にやる（拘束役が膝を打ち、二体目が歩く）。

### ゲーム側 10 段目: 敵の頭脳の土台（EnemyBrain の骨組み + EnemyGroup、2026-11-23）

敵の移植に入った。`EnemyBrain`（1,374 行の本体 + 7 つの partial で計約 3,500 行）は責務が絡み合っているので、**責務ごとに段階を分けて**移す。この段は「土台」。テストは合計 **600 件**。

- **`src/game/enemyGroup.ts`**（`EnemyGroup` + `EnemyRegistry`）: 攻撃トークンの調停（同時 2 体まで・同じ側の手前の敵を追い越して取れない・演出が順番を決める強制取得・上限を実行中に減らしても持っている権利は取り上げない）と、有効な敵の登録簿。
- **`src/game/enemyBrain.ts`**（`EnemyBrain` の土台）。済み:
  - 状態とフェーズ（`EnemyPhase` 7 値・`AttackId`・調整値は個体ごとのコピー・役割ごとの倍率）、`Update` / `LateUpdate`（壁押さえつけの位置・戻り・レーン合わせ・トドメ回避）。
  - **追跡と横回り**（輪の外で順番待ち、攻撃権を持っていても手前に塞がれたら返す、引き離されたら追い直す）、**間隔の維持**（仲間と 0.82m・彼女との最小距離・演出中は補正しない）、**向き**（経過時間から作る係数）、**回り込み**（`TryFlank`）。
  - **硬直**（膝蹴り・ベアハッグの締めを進める枠、拘束が解けていたら後始末）、**怯み**（実際に後ろへよろける）、壁の待避、**引き渡し**の固定・突き飛ばし・受け止め（`catchImpact`）・トドメ回避。
  - **見た目が読む値**: `punchPoseWeight`（通常・タッグ・顔パン・腹パンの押し込み）、`tagFaceCoil` / `tagFaceDrive`、`bellySinkDrive`、`bodyTargetBias`、`usesLeftPunch`、膝の溜め、手首の引き寄せの状態。
  - `WallEnemy`（壁の進行が動かす口）と `GroupMember` を実装している。
- **世界の注入**（`EnemyWorld`）: 彼女の位置と向き・`PlayerStats`・`PlayerGrapple`・グループ・時計・乱数・`GroundMount.Owns`。Unity の `FindFirstObjectByType` / `Time.time` / `Random` の置き換え。
- **次の段（空の既定を置いてある）**: `EnemyBrain.Attack`（259）/ `AttackSelection`（355）= 攻撃の抽選・予備動作・判定、`Lifecycle`（201）= 被弾・死亡・立ち上がり、`Grapple`（1,020）= 掴み・膝・締め・壁のアシスト、`Presentation`（70）。そのあと見た目の `EnemyFigure`（約 3,000 行）。

### ゲーム側 11 段目: 攻撃の抽選・予備動作・判定（EnemyBrain.AttackSelection / Attack、2026-11-23）

前段で移した `EnemyBrain.AttackSelection`（355 行）と `Attack`（259 行）のぶんのテストを `tests/game/enemyBrain.test.ts` に足した。実装は前段で移到済みで、この段では C# の式・定数から期待値を出して検証した。テストは合計 **618 件**（enemyBrain は 46 件、うち今回追加 18 件）。

- **抽選**: 役割ごとの重み（Grappler `[0.8,1.0,0.9,1.6]` / Striker `[1.6,1.2,0.7,0.25]` / Tools `[0.9,0.5,0.5,0.4]`）、乱数 0.5 なら Striker は total 3.75 の 1.875 で Heavy。直前と同じ攻撃を避け、2 連続までは許すが 3 連続は作らない（候補が無ければ null で回り込む）。間合い外・掴まれている間・掴みクールダウン中は候補から外す。掴みは背後からだけ。
- **予備動作**: 秒数は `windupOf × roleWindupScale`（Striker の Jab 0.35×0.82=0.287、Grab 0.55×0.82=0.451。Grappler は倍率 1）。狙いは「一振り指定 → `-punchzone` 固定 → 抽選（Jab 0.65 / Heavy 0.35 / Break 腹 / 他 顔）」の順。予備動作の終わりにフェイントを 1 回だけ選び、0.45 秒のクールダウンを置く。羽交い締め中・タッグ技・掴み・`feintChance=0` では引かない。
- **判定**: 拳が狙いの座標へ届けば命中（`lastHitZone` と HP 減少）、届かなければ空振り。硬直は `RecoverSeconds=0.7`、掴めたときは `GrappleLimitSeconds + 0.2 = 6.0` 秒（2.7+3.1+0.2）。予約（腹の押し込み・タッグ・pin/bearhug・手首引き寄せ）は 1 振りで使い切る。腹の押し込みは命中したときだけ移る。倒れた相手には当てず `CancelWindup` を呼ぶ。
- **投げ**: 背後拘束を正面から引き込める条件（背後 Kind=Back・正面にいる・届く・トークン確保）を満たさないと始めない。踏み込みは `SmoothStep(InverseLerp(0.45,1,...))` で、1 フレーム最大 0.52m。手首の輪の引き寄せでは踏み込まない。
- **はまりかけた点**: テスト側の前提違いで 4 件落ちた。① `GrappleLimitSeconds` は 5.8 で `+0.2` して 6.0（71 だと思い込んでいた）② `TryStartHeldThrow` は `BeginWindup(Grab)` を通すので予備動作は 0.12 ではなく 0.55×0.82=0.451 秒 ③ `StepIntoGrab` の発火は progress 0.45 を超えてから（27 フレーム必要）④ 正面の掴みの踏み込みには `IsPreparingFrontGrab` が true であることが要る（C# の `IsBehindPlayer() == IsPreparingFrontGrab`）。いずれも C# を読み直して期待値を直し、実装は変更していない。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（618 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 12 段目: 掴み・締め・壁のアシスト（EnemyBrain.Grapple、2026-11-23）

`EnemyBrain.Grapple.cs`（1,020 行）を `src/game/enemyBrain.ts` へ移した。テストは合計 **634 件**（enemyBrain は 62 件、うち今回追加 16 件）。C# の静的シーン検索・カメラ・音・見た目の踏み込みは、注入する口に置き換えた。

- **攻撃の入口**（`TryBeginAttack`）: 向き 0.9 以上・クールダウン明けでだけ始める。背後なら 0.65 の確率で掴み（`GrabReadyAt` と 1 回目の重複も見る）、`pinOrder` なら押さえつけ、正面ならベアハッグ（`BearHugChance=0.5`）か押さえつけ（壁の機会を守るため `CanStartWallPin` を先に判定）、`forceGrab` は最後の保険。トークンが取れなければ Strafe に戻す。
- **正面の条件**（`CanStartFrontGrapple`）: 0.80〜1.30m・彼女の正面（forward 0.6 以上）・相手の向き 0.6 以上・拘束中でない・`PinCooldown=2.5` 秒明け。`CanPin` が必要なのは Pin だけ、BearHug は全員使える。
- **種類ごとの開始**: `TryGrab` は背後だけ。走っている彼女には `AnkleChance` で足取り、`ForcedGrabKind` で撮影用に固定できる。`TryPin` は膝 5 発と 2.7 秒の猶予をセットし、壁が近ければ `tryWallPin`（彼女 0.46m・拘束役 0.38m 手前へ押し出す）。`TryBearHug` は膝を入れず、2.7 秒後から `BearHugSqueezeInterval=0.65` ごとに締める。手首の引き寄せは道具役・背後・範囲外を拒み、0.42 秒の構えで `pinPending` を立てる。
- **追撃**: 膝は `PinKneeDamage=4` と腹 `HeldKneeBellyDamage=12`。最後の 1 発で `OnWallKneesFinished`（壁は段階進行へ）か `TryPinChain` を呼ぶ。締めは `BearHugSqueezeDamage=2`、壁の腹パンは `WallSplitPunchDamage×scale` と腹 `WallSplitPunchBelly×scale`（顔なら腹は入らない）。掴まれている相手からのダメージは `GrabbedDamageFromOthers=0.5` が掛かる（C# の DamageResolver と同じ）。
- **壁のアシスト**: 二体目は彼女の右側（-X）に付く。呼ばれるまで 1.75m の壁際で待ち、呼ばれたら 1.0m/s で 0.85m の真横へ歩き、着いたら ready を立ててから 1.2m/s で持ち場へ回り込む。拘束役は +X の持ち場へ定速で回り込む（二人のカメラが背中にならないため）。三人がかりの持ち場・膝の溜め・顔の踏み込みは `WallDirector` の既存の値をそのまま読む。
- **後始末**: `ClearTransientAttackState` は拳の押し込み・タッグ予約・手首引き寄せ・突き押しを落とす。`ClearGrappleState` は壁の戻り 0.25 秒と回避の残留を消す。`CancelWindup` / `EndRecover` はトークンを返し、`AttackCooldown=1.4` 秒を空ける。見た目の踏み込み（`lungeOffset`）は位置へ吸収して root を戻す。`ForceStagger` は死亡中のみ無視し、重さ 1.6 でよろける。
- **注入した口**: `EnemyWorld` に `wall`（`WallQuery`: 壁サイト検索・三人目・二人がかりの重み・持ち場）、`beginWallPin`、`noWallPin`、`lungeOffset` / `clearLungeOffset`、`tryPinChain`、`ankleChance`、`cameraRightOf` を追加。`WallDirector` に `WallQuery` を実装させ、`WallPinSite` に `faceZ` と `x` を足した（既存テストのモックも更新）。
- **はまりかけた点**: `ClearTransientAttackState` が実装されたことで、予約を `BeginWindup` より前に立てていた既存テスト 3 件が落ちた。C# では `BeginAttackWindup` が先にクリアし、その後に `TryStartTagPunch` が予約を立てるので、テストの順を直した。実装は変更していない。膝のチェーン呼び出しは `pinKneesLeft == 0` のときだけ（デクリメントは `TickHeldRecover` 側）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（634 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 13 段目: 被弾・死亡・立ち上がりと予告の見た目（Lifecycle / Presentation、2026-11-23）

`EnemyBrain.Lifecycle.cs`（201 行）と `EnemyBrain.Presentation.cs`（70 行）を `src/game/enemyBrain.ts` へ移した。テストは合計 **641 件**（enemyBrain は 69 件、うち今回追加 7 件）。これで `EnemyBrain` の 8 つの partial がすべて揃った。

- **被弾**（`TakeHit`）: `DamageResolver.resolve` に任せ、必ず `Hit` イベントを出す。死んだら `Die`、怯み段階があれば `EnterStagger`。`EnterStagger` は掴んでいた相手を離し、踏み込みを吸収し、予告を隠し、拘束・一時フラグ・攻撃トークンを落とす。
- **怯みの秒数と重さ**: Small 0.20s / 重さ 1、Medium 0.40s / 1.4、Large 0.80s / 1.8（設定の `StaggerSeconds*` が 0 なら CombatConstants へフォールバック）。`EndStagger` で重さ 1 に戻し、`AttackCooldown=1.4` 秒を空けて Chase へ。
- **死亡**（`Die`）: 非活性化、グループから登録解除、トークン返却、`Died` イベント。死体を障害物にしないためコライダー相当を切る（three.js 側は `isActiveAndEnabled` で表現）。`Revive` は HP 全回復・`RiseSeconds × Random(1..1.4)`（乱数 0.5 なら 1.6×1.2=1.92 秒）の立ち上がり・グループへ再登録。
- **プレビュー用**: `ResetForMotionPreview` は演出の残り（構え・固定・回避・壁の戻り・よろけ）を全部消して立ちへ戻す。`ClearPreviewHold` は構えだけ解除。
- **予告**（`Presentation`）: Unity では予告球を使うが、このスパイクでは廃止済みなので `EnemyWorld.telegraph`（show / hide / setVisual）へ注入した。スケールは `SmoothStep(t)` で `TelegraphStartScale=0.35` → `TelegraphMaxScale=3.5`、残り `TelegraphMaxHoldSeconds=0.1` 秒は最大固定。色は StartColor `(0.45,0.45,0.45)` → Color `(1,0.28,0.18)` へ同じ `grow` で補間。
- **はまりかけた点**: `Revive` のテストで HP を 0 にしただけで呼ぶと、Phase が Dead でないので何も起きなかった。C# も `Phase != Dead` なら戻すので、`update()` を 1 回回して死亡を確定させてから呼ぶようテストを直した（実装は変更なし）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（641 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 10 段目: 敵の骨格と外観（EnemyFigure.Build / Primitives、2026-11-23）

`EnemyFigure` の移植を開始した。Unity 側は 7 ファイル合計約 144KB（うち `Step.cs` が 77KB）あるので、責務ごとに段を分ける。この段は **骨格の組み立てと外観**（`Build.cs` 383 行 + `Primitives.cs` 88 行）。`src/rig/enemyFigure.ts` を追加し、テストは合計 **648 件**（新規 7 件）。

- **寸法**: 身長 h に対する C# の比をそのまま移植（腰 0.515 / 胸 0.080 / 頭 0.255 / 肩 0.200・左右 0.115 / 上腕 0.175 / 前腕 0.165 / 股 0.062 / 太もも 0.235 / すね 0.245）。手首から拳の中心までは前腕の 0.24 倍。
- **色**: 役割ごとの装甲・発光色（Grappler オレンジ `0xff8a26` / Tools 緑 `0x40ff8c` / Striker 青 `0x33b3ff`）。`MeshStandardMaterial` に C# の metallic / smoothness を設定（装甲 0.10/0.80、関節 0.30/0.50、バイザー 0.60/0.92、発光は emissiveIntensity 2.6）。拳だけは発光材質（`weaponSteel`）に差し替え、予備動作で光らせられるようにした。
- **骨格**: `Root → Hips → Chest → Head`、`Chest → Shoulder → Elbow → Wrist → Fist`、`Hips → Hip → Knee → Ankle` の階層。関節は `THREE.Group`（角度だけを動かす）、パーツは球・カプセル・箱のメッシュ。C# の `Blob` / `CapsuleShaped` / `Capsule` / `Box` に相当する生成関数を揃えた。
- **装甲パーツ**: 胸のコア・鎖骨のダクト・腹帯・肩パッド・肘/膝当て・すね装甲・バイザー・光る目・トサカ・耳ポッド・首輪・背骨ライン・腕脚のライン・顎当てまで、C# の位置と大きさを h の比で移植。
- **Unity 依存の置き換え**: `Material` → `MeshStandardMaterial`、`GameObject/CreatePrimitive` → `THREE.Mesh`、`Collider` の破棄は不要（three.js のメッシュは当たり判定を持たない）。`OnDestroy` のマテリアル破棄も GC に任せた。
- **まだ無い**: 姿勢（`Step.cs` / `AttackPose.cs` / `Mount.cs` / `HoldPose.cs` 群）、鉄パイプ（`BuildWeapon`）、足の IK、呼吸・歩き・怯み・死亡のモーション。したがってこの段では **画面の敵はまだ動かない**（骨格を組んでテストしただけ）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（648 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 11 段目: 敵の基本姿勢・歩き・攻撃モーション（Step / AttackPose、2026-11-23）

`EnemyFigure.Step.cs`（1,297 行）のうち **フェーズ別の基本姿勢** と `EnemyFigure.AttackPose.cs`（164 行）を `src/rig/enemyFigurePose.ts` へ移した。テストは合計 **661 件**（新規 13 件）。

- **PoseTarget / 補間**: C# の 25 個の値をそのまま持つ `PoseTarget` と、補間後の現在値 `EnemyPoseState`。適用は `1 - exp(-14*dt)`、倒れだけ死亡時 `1 - exp(-4*dt)`（C# どおり）。`instant` ならそのまま代入。
- **歩き**: 接地割合 0.62 → 小走り 0.44（`JogAmount = SmoothStep(InverseLerp(1.1, 2.3, speed))`）、歩幅 `clamp(0.10 + speed*0.085, 0.11, 0.31)`。進んだ距離で位相を回すので 60fps と 144fps で足の回転が揃う。接地中は足首を地面に固定し、遊脚は `sin(π * a^0.8)` の弧で戻す。横歩きでは歩幅を 0.55 倍にして足が交差しないようにする。腰を軸足へ預け、停止中は呼吸（1.6Hz）と重心移動を入れる（個体ごとに位相をずらす）。
- **攻撃**: 予備動作 0.55 秒で振りかぶり完了、0.88 から打ち込み開始。攻撃の種類ごとに腕・肘・上体の値が違う（例: Heavy の CockArm 36 / StrikeArm -78、Break は 92 / -84、Jab は 34 / -70）。判定の 1 フレームは伸び切り、硬直は 0.055 秒で振り切り 0.18 秒かけて戻す。予備動作の終わりと硬直の振り始めで同じ値を使うので、切り替わりの 1 フレームで腕が飛ばない。
- **怯み**: 頭 50ms・腕 80ms 遅れて付き、反り → こらえる 2 段。重い一撃（重さ 1.8）は 0.14 秒後から腹を抱える折れが入る。
- **死亡**: 0.5 秒で倒れ、膝が途中で一番深く畳んでから伸びる（`Fall = -84`、腰は 0.35 倍へ沈む）。
- **まだ無い**: `BuildHeldPose` / `BuildGrabPose` / `BuildPunchPose`（タッグ腹パン・顔パン） / `BuildPushPose` / `BuildCatchPose` / `BuildHugPinPose`（ベアハッグ・押さえつけ） / `BuildWallSplitKneePose` / `BuildGetUpPose` / `BuildWristPose`（壁の腕 IK） / `BuildHaulPose`（引き起こし）。Apply 側の足 IK（`SolveTwoBone`）、床クランプ、踏み込み（`ApplyLunge`）、拳の発光も次の段。したがって **敵は歩いて殴るところまで再現できるが、拘束・壁の姿勢はまだ**。
- **はまりかけた点**: テストの期待値を C# の式から読み違えて 5 件落ちた。① 静止時も腕振りの肘 24+14 が残るので 68（52 ではない）② 腰の上下は `cos(4πu)` の分だけ揺れる ③ 硬直 0.33 秒では `s=0.5` で構えへ戻りつつある ④ 重い怯みは反りが 1.8 倍なので light より深くなる ⑤ 死亡の膝は `deadProgress` の積算値（最初の 0.1 秒で 0.2 進む）で計算する。いずれもテストを直し、実装は変更していない。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（661 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 12 段目: 拘束・タッグパンチ・押し・受け止め（BuildHeldPose 群、2026-11-23）

`EnemyFigure.Step.cs` の残りのうち `BuildHeldPose` 群（429〜928 行）を `src/rig/enemyFigureHoldPose.ts` へ移した。テストは合計 **675 件**（新規 14 件）。Unity の `Camera.main`（膝をどちらで入れるか）と `EnemyFigure` の撮影用フィールド（`_tagArmL` など）は、入力の値として受け取るようにした。

- **掴み**（`BuildGrabPose`）: 予備動作の 0〜0.62 で両腕を開き、0.72〜1.0 で前へ出す 2 段。掴んだ後は背面拘束なら覆いかぶさる形（腕 -78 / 膝 62・40 / 前傾 -2° / 腰を 0.17m 落とす）、足取りなら深く沈む（腰 -0.36m / 膝 96・74 / 脚 -44°）。掴みの踏み込みは IK の足首目標を直接書き、`LegsExact` を立てる。投げの引き込みは上体 +18°・膝 +16°。
- **タッグ腹パン**（`BuildPunchPose`）: 狙いが腹のときだけ腰を落として前へ倒す。腹パンは `BellyPunchDrive` で体重を前足へ移し、後半ほど膝を深く折る。拳を引いても腰を上げない（`HoldsBellyPunchGuard`、最低 `restY - 0.20m`）。休符では guard を 0.55 倍して体を起こす。
- **タッグ顔パン**: 溜めは打つ拳側へ上体をひねり（TorsoYaw 24°）、振り抜きは逆（-34°）。腰は踏み込み 0.18m まで、拳は頬の横（肘 132°）に構える。左で打つ場合は値が左右反転する。
- **押し・受け止め**: 突き飛ばしは 0.03→0.13 秒で手を届かせ、0.19→0.36 秒で戻す。受け止めは衝撃で上体を沈め、`HandOffTurn` の `sin(πt)` で片腕を誘導する。送り手は押し切った腕を戻して見送る。
- **ベアハッグ / Pin**: 抱え上げると上体が起き、締めると少し沈む。Pin はもがかれるほど上体が起こされ、膝蹴りはカメラ側の脚で入れる（壁では腰を 0.26m 沈めて低い膝にする）。壁押さえつけは体重を壁へ預け、ずり落ちるほど膝を折る。
- **壁の二体がかりの膝**: 溜めでしゃがみ、突き上げで camera 側の膝を腹へ入れる。この間 IK を FK に切り替える（`LegsExact = false`）。蹴り（脚を伸ばす種類）は膝を上げずに脚をまっすぐ出す。
- **まだ無い**: `BuildGetUpPose`（立ち上がり 5 点補間）、`BuildWristPose`（壁の腕 IK・左右反転）、`BuildHaulPose`（引き起こし）、`Mount.cs` / `BackHoldPose` / `PinHoldPose` / `OverheadHoldPose` / `AnkleHoldPose` 群（腕を彼女の手首へ合わせる IK）。`ApplyPoseTarget` の足 IK・床クランプ・踏み込み・拳の発光も未接続。したがって **姿勢の数値は揃ったが、腕を彼女に合わせる IK が無いので、まだ画で確認できる段階ではない**。
- **はまりかけた点**: テスト期待値を 5 か所読み違えた（掴みの踏み込みは `sin(π*step)` なので step=1 では足が上がらない / 腹の構えは `lerp(-12,18,0)=-12` が足される / 受け止めは `lerp(-58,-44,1)=-44` が基準 / ベアハッグは progress=0 なら 8-4=4 / 壁の蹴りは raise 8 に反対側の 10 が足されて 18）。いずれも C# を読み直してテストを直し、実装は変更していない。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（675 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 13 段目: 立ち上がり・手首・壁の位相と仕上げ（Step.cs 完結、2026-11-23）

`EnemyFigure.Step.cs` の残り（930〜1294 行）を `src/rig/enemyFigureFinish.ts` へ移した。これで Step.cs の全経路が移植済み。テストは合計 **688 件**（新規 13 件）。

- **立ち上がり**（`BuildGetUpPose`）: C# の `Rise*` テーブル（倒れ -84° → 腰 0.35H → 膝 105° → 立ち）を 6 点で保持し、`SampleRise` は `SmoothStep(0,1,InverseLerp(keys[i-1],keys[i],t))` で区間補間する。立ち上がり中は脚を角度で作り（`LegsExact=false`）、武器を隠す（rise < 0.9）。掴みの予備動作も武器を隠す。
- **手首**（`BuildWristPose`）: 既定 折り 8° / ひねり ±12°。Windup -16°/-22°、判定 2°/-4°、硬直 12°/-8°、怯み 18°、死亡 4°。タッグ顔パンは両手 3°、腹パンは 0°、掴みは 0°。左打ちのときは腕・脚・肩・上体 yaw/roll・腰 x をすべて反転する（右で書いた姿勢をミラーする方式）。
- **壁の位相**: `WallStage.Throw` で上体 18°・腕 -72°、`Slam` / `Lean` で手を離す、`TossWindup` で side×-24°、`TossAir` で side×42°・腕 -75°。位相は `GrappleSession.stage` と `WallDirector.wallTossSide` を入力で受け取る。
- **仕上げ**: `ApplyLunge` は windup 0.75 から踏み込み、判定で 0.40m。腹パンは「間合い - BodyGap」まで、顔パンは 0.06m までに制限。背面拘束は 0.03m 余分に前へ。`ApplyFloorClamp` は倒れているとき足首・腰・胸・頭の最低点が床に着くよう root を持ち上げる。足 IK は 2 骨をコサイン定理で解き、`LegsExact` のときだけ使う。拳の発光は charge 0.55 以降で脈打たせる。
- **はまりかけた点**: `SampleRise` で `SmoothStep(keys[i-1], keys[i], t)` と書いてしまい、キー位置の補間が壊れた（0.2 で -70 になるはずが -83.7）。C# は第 3 引数に `InverseLerp` を渡すので修正した。ほかはテスト期待値の読み違え（Slam の release 0.55、TossWindup の progress 0.5、腹パンは zone=Body が必要、背面拘束は実際に `begin()` して captor を立てる必要、床クランプは足首ではなく root を沈める）。いずれも C# を読み直して直し、実装は `SampleRise` 以外変更していない。
- **まだ無い**: `Mount.cs` / `BackHoldPose` / `PinHoldPose` / `BearHugPose` / `OverheadHoldPose` / `WallAssistPose` / `AnkleHoldPose` / `HaulUpPose` / `WallKneeStrikePose` 群（手首・足首を彼女のボーンへ合わせる IK）。`EnemyBrain` の状態を `EnemyFigure` へ結線する層（`EnemyFigure.Step()` 相当の runner）も未実装。したがって **Step.cs の数値は揃ったが、まだ画面の敵は動かない**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（688 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 14 段目: IK の土台と小さな HoldPose（2026-11-23）

HoldPose 群のうち小さい 3 つ（`AnkleHoldPose` 65 行 / `WallKneeStrikePose` 68 行 / `EnemyFigure.HoldPose` 39 行）と、全群が共通で使う 2 骨 IK・肘の蝶番合わせを `src/rig/holdPoseIk.ts` へ移した。テストは合計 **698 件**（新規 10 件）。

- **2 骨 IK**（C# の `ProceduralRig.SolveTwoBone`）: 上腕/前腕の長さからコサイン定理で肘の角を求め、pole で曲がる面を決める。上腕・前腕の「局所 -Y」を world の狙い方向へ向ける（親の回転を打ち消す）。届かない目標でもまっすぐ伸びきって破綻しない。
- **肘の蝶番**（`SettleElbowHinge`）: IK は上腕のロールを決めないので、肘がローカル X 以外で曲がると可動域チェックに引っかかる。法線 n と上腕のローカル X の符号付き角度で上腕を軸まわりに回し、肘を純粋な `-bend°` だけに戻す（手首の位置は動かない）。曲げ角 1° 未満・175° 超は触らない。
- **AnkleHoldPose**: 足取りの彼女の左足首（+0.03m）と、足首から腰へ 24% のすねを、左右の腕で掴む。足首に近い側の腕を選ぶ（`Dot(grip - 自分, right) < 0`）。肘は外側・下へ向ける（outward 0.35m、下 0.40m）。
- **WallKneeStrikePose**: 腹の点（足元から 0.86m・彼女の正面へ 0.19m、蹴りなら 0.14m）へ、内側の脚の付け根を回す。膝入れは膝、蹴りは足首を向ける。効きは `SmoothStep(thrust)`、thrust ≤ 0.02 なら何もしない。
- **背面拘束の土台**（`PoseBackHold` / `BraceHoldUpperBody` / `PlantHoldFeet`）: 腰を `fold` で 0.065m 沈め、`lift` で 0.055m 上げ、上体を `-19*fold + 24*lift + leanBack` で折る。足は元の位置へ 2 骨 IK で戻す。被弾の上体は前フレームの角に重ねる（ヒットストップ中も効く）。
- **はまりかけた点**: 最初の IK は upper/lower の position だけを動かし、upper 自身を向けていなかったので手首が 0.25m ずれた。upper と lower の world 方向を直接設定するよう修正した。テスト側は、届かない距離に目標を置いていた（腕の長さ 0.6m 以内に変更）、`leanBack=-4` のとき胸の X 角は `-10 + 23 = 13°` だった、足首の目標は腰ローカルではなく world で渡す、の 3 点を直した。
- **まだ無い**: `BackHoldPose`（23KB）/ `PinHoldPose`（29KB）/ `BearHugPose` / `OverheadHoldPose` / `WallAssistPose` / `HaulUpPose` / `Mount.cs`。これらは手首を彼女のボーンへ合わせる本格的な IK を含む。`EnemyBrain` と `EnemyFigure` を結線する runner も未実装で、**画面の敵はまだ動かない**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（698 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 15 段目: 壁の二体がかりとベアハッグの腕（2026-11-23）

`WallSplitArm`（124 行）/ `OverheadHoldPose`（169 行）/ `WallAssistPose`（94 行）/ `BearHugPose`（132 行）を `src/rig/wallHoldPoses.ts` へ移した。テストは合計 **707 件**（新規 9 件）。

- **WallSplitArm**: 二体がかりの空き手。腹パンは「拳が胸元の溜め（`her + 1.00m + front*0.56 + side*0.30`）から腹（0.88m + front*0.12）へ、windup の 0.10 秒前から 0.10 秒かけて届き 0.18 秒で戻る」。顔パンは頭の骨の実位置（既定 1.45m）を狙う。打たない間は `Guard`、三人がかりで手を離した腕は `Relax`（脇へ下ろす）。
- **OverheadHoldPose**: 押さえ役の両腕を彼女の手首へ合わせる。壁へ寄る間は `WallGripWeight`、貼り付いた後は手首から前腕（肘寄り）へ 0.22 倍ずらして届かせる。二人がかりでは左手を空けて腹パン、三人がかりでは右手も離す。`WallGripWeight >= 0.99` で貼り付いていないときは、彼女の手首を敵の手首が届いた位置へ寄せて接触を保つ。
- **WallAssistPose**: 二人目の左手で彼女の右前腕（手首→肘 25%）を掴み、右手で腹を打つ。三人目は内側の腕を `Relax`。
- **BearHugPose**: 両腕を彼女の上腕の外から背中へ回す。手の位置は `Spine` と `Chest` の 80% 補間から `forward*0.098` 手前。抱え上げると手を上へ、締めると内側へ（spread 0.088→0.076）、引き寄せでは胸元へ。締め中は 31Hz・0.008m の震えを入れる。
- **はまりかけた点**: テストの彼女側のボーンを敵から 2.7m 離して置いていたため IK が届かず失敗（C# でも届かない距離）。届く範囲へ置き直した。また `settleWrist` が彼女のボーンを直接動かすと後続の検証が壊れるので、重みを 0.8 にして回避した。顔パンの腕は上体の前傾で肩が下がるため、高さの比較は「床より上」に緩めた。
- **まだ無い**: `BackHoldPose`（23KB）/ `PinHoldPose`（29KB）/ `HaulUpPose` / `Mount.cs`。`EnemyBrain` と `EnemyFigure` を結線する runner も未実装で、**画面の敵はまだ動かない**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（707 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 16 段目: 背面拘束の拳と腕（BackHoldPose、2026-11-23）

`BackHoldPose.cs`（413 行）を `src/rig/backHoldPose.ts` へ移した。テストは合計 **716 件**（新規 9 件）。

- **拳の狙い**（`AimPunch`）: 毎フレーム彼女の今の体から狙いを取り直す（ホーミング）。通常のパンチはベルトの左右へ振るため狙いの z を自分の z に寄せる（タッグ技は触らない）。腹パンは「拳を脇の溜め（`outside*0.08`・下 0.24・前 0.18）から腹（`forward*(0.13 - sinkDepth*sink)` + 上 `sinkRise*sink`）へ」。`BellySinkDrive` で奥へ押し込み、打つほど深く引く。左右が切り替わるとき、前の腕の角度を 0.12 秒でフェードして戻す。
- **タッグ顔パンチ**（`AimTagFacePunch`）: 溜め（振り始めの拳を自分のローカルに控える）→ 弧（外側 0.30m・前 0.20m・上 0.08m）→ 頬（頭中心から拳 1 つぶん手前 0.17m）を、重みの 2 乗で進む。肩から 0.34m 未満へ寄りすぎると肘の曲がる面が反転するので最小距離を保つ。命中した瞬間の角度を控え、振り抜き（Recover）は軌道で戻さずその角度から構えへ slerp する（拳が 40cm 飛ぶのを防ぐ）。
- **肩の掴み**（`AimShoulderGrip`）: 掴みかけは windup 0.65→0.95 で重みが上がる。突き飛ばしは 0.045→0.13 で手を届かせ 0.19→0.28 で戻す。受け止めは `(1 - CatchImpact) * (1 - SmoothStep(HandOffTurn))`。
- **背面拘束の腕**（`Solve`）: 彼女の脇の前の縁（上腕付け根より下 0.14m・体側 0.08m・前 0.03m）へ手首を置き、肘は脇の下を通す。腹パン・顔パン・もがき・抱え上げ・トドメの震えで肩の逃がし方と肘の高さを変える。`grabContactWeight` で肩位置へ寄せる。
- **はまりかけた点**: `slerpQuaternions(prev, upper.quaternion, weight)` と第 2 引数に自分自身を渡していたため、copy 後に参照が壊れて IK の結果が消えていた。狙い角度を `clone()` してから slerp するよう修正（実装バグ）。ほかはテストの目標が届かない距離にあったこと、ローカル位置ではなく world 位置で検証する必要があったこと、elastic な腕の長さの期待値を前腕長から計算し直したこと、の 3 点を直した。
- **まだ無い**: `PinHoldPose`（29KB）/ `HaulUpPose` / `Mount.cs`。`EnemyBrain` と `EnemyFigure` を結線する runner も未実装で、**画面の敵はまだ動かない**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（716 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 17 段目: 押さえつけの手と膝（PinHoldPose、2026-11-23）

`PinHoldPose.cs`（496 行）のうち姿勢部分（`Solve` と膝の腹合わせ `AlignPinKnee`）を `src/rig/pinHoldPose.ts` へ移した。テストは合計 **724 件**（新規 8 件）。カメラの構図処理（`RequestCinematicShot` / `HoldFocus` / 頭の枠内補正など約 350 行）は、three.js 側に `ThirdPersonCamera` 相当が無いので対象外。

- **手の狙い**（`Solve`）: 彼女の前腕の手首寄り 75%（`Lerp(lowerArm, hand, 0.75)`）を掴む。肘は外へ 0.55m・下へ 0.30m に開く（腕を体の前で交差させない）。`contact=1` なら肩の位置から前 0.045m へ寄せる。もがかれるほど手の狙いが上がる（`lift = 0.12 * Progress`）。右手は彼女の左腕、左手は右腕（同じ側だと腕が交差して見える）。
- **腹の表面**（`pinBellyPoint`）: レーンでは胴の線（`chest - spine`）へ射影した正面、壁では水平の正面を使う（前傾時に狙いが股間へ下がるのを防ぐ）。表面は `0.085 + 身長*0.039`m。壁ではさらに膝の半径ぶん手前へ出し、1.5cm 沈ませる。高さは腰（spine）の少し上、壁では `spine.y - 0.03`。
- **膝の腹合わせ**（`AlignPinKnee`）: 腿の長さを変えずに膝を腹の表面へ載せる。壁では「回転＋平行移動」で `y` を -0.10〜0.06m、水平を 0.40m までに制限（骨盤を持ち上げると足が浮く）。レーンでは `toBelly - 腿の長さ`（最小 -0.065m）だけ骨盤を動かす。膝頭を当てたあと脛と足先は反対側へ畳み、軸足を元の接地位置へ 2 骨 IK で戻す。
- **膝の反動**: キック中に胸 33°・顎 20° 引く（`BraceHoldUpperBody(33*kick, 0, 20*kick)`）。
- **はまりかけた点**: `BraceHoldUpperBody` の胸 X 角は `-leanBack` なので 33° ではなく -33° になる。テストの期待値を直した（実装は変更なし）。
- **まだ無い**: `HaulUpPose` / `Mount.cs`、`EnemyBrain` と `EnemyFigure` を結線する runner。カメラの構図処理も未移植で、**画面の敵はまだ動かない**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（724 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 18 段目: 引き起こしの腕（HaulUpPose、2026-11-23）

`HaulUpPose.cs`（125 行）を `src/rig/haulUpPose.ts` へ移した。テストは合計 **729 件**（新規 5 件）。

- **脇の下へ差し込む**: 彼女の体に沿った 3 軸（up = 腰→胸、side = 右肩→左肩、front = up×side）を作り、敵がいる面 `near` と反対 `far` を求める。仰向けなら背中側から、うつ伏せなら胸側から抱え上げる。手の行き先は `insert = armpit + near*0.03 + outward*0.02`（差し込み）から `hook = chest + far*0.09 + outward*0.08 + up*0.01`（すくい上げ）へ、`scoop = SmoothStep(InverseLerp(0.04, 0.40, Lift))` で補間する。脇は肩の付け根から下 0.09m・内側 0.03m。
- **重み**: `SmoothStep(InverseLerp(0, 0.5, Grip))`。肘のヒントは肩の外 0.30m・頭側 0.10m・敵側 0.10m。
- **頭との干渉回避**: 点と線分の距離を測り、頭と上腕/前腕が 0.28m 未満なら肘を外へ 0.12m ずつ張り出す（最大 0.72m）。上から押さえる形にならないよう、肘を真上に置かない。
- **はまりかけた点**: テストで「肘を張り出しても手首は動かない」のに手首の位置差を検証して失敗。C# も同样に goal は手首の位置を決めるので、検証を上腕の向き（quaternion）に変更した。また頭を敵の肩から遠くに置いていたため flare ループが回らず、頭の位置を肩の近くへ直した。
- **まだ無い**: `Mount.cs`、`EnemyBrain` と `EnemyFigure` を結線する runner。カメラの構図処理も未移植で、**画面の敵はまだ動かない**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（729 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 姿勢の移植 19 段目: 馬乗りの姿勢（EnemyFigure.Mount、2026-11-23）

`EnemyFigure.Mount.cs`（169 行）を `src/rig/mountPose.ts` へ移した。テストは合計 **737 件**（新規 8 件）。`GroundMountAttack` は Feel/ 側で未移植なので、必要な値（段階・進み具合・側・狙いなど）は入力で受け取る。

- **腰・胸**: 段階ごとの `kneel`（Mount は progress 0.18→0.90 の SmoothStep、Dismount は 1-t）、`seated`（0.34→0.92）、`transfer = sin(πt)`、`rollGrip` / `rollPull` / `knockArc` から腰の高さ 0.48→0.39m・胸の前傾 53°→32°・もがきの震え（26Hz）を組み立てる。振りほどかれると上体が跳ね上がる。
- **脚**: 両膝を開き（左 -57° / 右 -27°、swing でさらに -23°）、脛を床に沿って後ろへ畳む。膝の曲がりは `Angle(thigh, shin)` を基本に、seated で 83° / 111° から補間、0〜132° にクランプ。足首は -12°。
- **腕**: 拳を胸元に溜めてから頬の外側（`contact + side*0.42 - forward*0.10`）を通って腹へ sweep する。振り抜きでは頬をかすめて外側へ戻す。肘は外・手前・下へ開く。届かない距離でも肘が 128° 以上曲がらないよう `minReach` で目標を制限する。転がすときは肩と胸を掴む方へ手を寄せる。
- **はまりかけた点**: テストで「progress 0.35 の腰は 0.6m 未満」と期待したが、`kneel` がまだ 0.13 なので 0.85m だった（C# の補間どおり）。また胸の前傾は序盤のみ 53° ではなく、kneel と seated の両方で決まり終盤は 32° へ寄る。いずれもテストの期待値を直し、実装は変更していない。
- **まだ無い**: `EnemyBrain` の状態を `EnemyFigure` へ結線する runner。`Feel/`（GroundMountAttack 本体）も未移植で、**画面の敵はまだ動かない**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（737 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 14 段目: EnemyBrain → EnemyFigure の結線 runner（2026-11-23）

`src/game/enemyFigureRunner.ts` を追加。`EnemyFigure.Step()` / `LateUpdate()` 相当の流れを、移植済みの各姿勢関数へ結線した。テストは合計 **742 件**（新規 5 件）。

- **流れ**: ① Attack→Recover の切り替えで振り抜きタイマー 0.20 秒を再生 ② Brain の位置・yaw を骨格の root へ写す ③ `tickMotion` で歩行の速さ・位相・向きを更新 ④ `buildPhasePose`（Chase/Strafe/Windup/Attack/Recover/Stagger/Dead）⑤ `buildHeldPose`（掴み・タッグ・押し・受け止め・ベアハッグ/Pin・壁の膝）⑥ `buildFinishPose`（立ち上がり・手首ミラー・壁の位相）⑦ `applyPhasePose` で補間して関節へ流し込み ⑧ 足 IK・床クランプ・踏み込み・拳の発光 ⑨ 各 HoldPose。
- **注入**: 彼女の位置・向き・カメラの側・壁クエリ・発光材質・乱数・時刻を `FigureRunnerEnv` で受け取る。`EnemyBrain` の `hold` / `world.wall` からも値を読む。`WallQuery` に `wallSplitKneeThrust` と `wallTossSide` を追加し、`WallDirector` が実装している。
- **まだ効いていない結線**: `applyHoldPoses` は口だけを確保した状態（彼女側の `TargetRig` が three.js にまだ無いため）。各 HoldPose の関数自体は移植済みで、TargetRig を渡せるようになれば有効にできる。また `WallSequence` の載せ替え、Feel/ の `GroundMountAttack` 本体も未実装。**画面の敵はまだ動かない**。
- **はまりかけた点**: `GrappleSession` に `wallPhaseProgress` が無く、位相は `stageProgress` だった（テストではなく型チェックで検出）。`wallTossSide` は `WallDirector` 側にあるので型を追加した。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（742 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 15 段目: 壁の段階定数の回帰テスト（2026-11-23）

`WallSequence`（簡易版）と `WallDirector`（移植版）の段階定数が一致することを固定した。テストは合計 **745 件**（新規 3 件）。`WallDirector` の `StageSeconds` を export し、`WallSequence` の `WallStageSeconds` と同じ値かを比較する回帰テストを追加した（掴み 0.22 / 引き上げ 0.46 / 投げ 0.30 / 叩きつけ 0.13 / ずり落ち 0.57 / 掴み直し 0.28 / 拘束 0.52 秒）。載せ替えの際に片方だけ定数を変えて画がズレるのを防ぐのが目的。

- **まだ載せ替えていない**: `main.ts` は今も `WallSequence`（簡易版）で動いている。WallDirector はテスト上で進行が検証済みだが、main.ts が読む `herPosition` / `stats` / `onHit` / `onStage` などの API を橋渡しするアダプタがまだ無い。敌人の位置・向き・手首 IK も未結線。
- **画で確認していない**: `?animpose` と手書きの壁ポーズの並べ比較。したがって **既定を切り替えるのはまだ早い**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（745 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 16 段目: WallDirector の WallSequence 互換アダプタ（2026-11-23）

`src/game/wallDirectorAdapter.ts` を追加。`WallDirector` を `WallSequence`（簡易版）と同じ読み取り口（`herPosition` / `herYaw` / `stats` / `session` / `heldBelly` / `punchesDone` / `isDone` / `phase` / `onStage` / `start()` / `update(dt)`）で包み、`main.ts` の壁の場面に差し込める形にした。テストは合計 **749 件**（新規 4 件）。

- **受け取る依存**: `PlayerGrapple` / `PlayerStats` / `PlayerMotor` / `WallEnv` / `WallPinSite` / 彼女の開始位置と向き。内部で `WallDirector` を作り、`grapple.hooks` は director が設定する。
- **進行**: `update(dt)` で director を回し、段階が変わったら `onStage` を出す。`session.isWallToss` または `stats.isDown` で phase を `down` に、起き上がりが終わると `done` にする。
- **テスト**: 読み取り口が WallSequence 相当であること、`start()` で位置と HP が戻ること、90 フレーム回すと Grab から段階が進むこと、ダウンで phase が `down` になること。
- **まだ差し替えていない**: `main.ts` は今も `new WallSequence()` を使っている。アダプタは用意できたが、 enemies の実体（`EnemyBrain` + `EnemyFigure`）を WallDirector に渡す配線と、手首 IK（TargetRig）の結線がまだ。 **`?animpose` との並べ比較も未実施**。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（749 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 17 段目: アダプタの WallSequence 互換 API を補完（2026-11-23）

`WallDirectorAdapter` に `main.ts` が読む WallSequence 互換の API を追加した。テストは合計 **750 件**（新規 1 件）。

- 追加した口: `adhereWeight`（`grapple.wallAdhereWeight`）、`tossSide`（`director.wallTossSide`）、`downAge`、`forcedTossForward`、`autoGetUp`、`random`、`strikeOf(who)`。既存の `adhereWeight` が `session.wallGripWeight` を返す重複定義になっていたので、`wallAdhereWeight` 側に統一した。
- **main.ts はまだ差し替えていない**: `seq` は 64 箇所で使われ、WallSequence 固有の API（`phase === 'pause'` / `motor.isAirborne` / `stats.downIsForward` など）に依存している。`seq` を共用型にすると破綻するので、`?walladapter` のようなオプションで段階的に切り替える必要がある。今回はその下準備として互換 API を揃えた。
- **画で確認していない**: `?animpose` との並べ比較は未実施。既定を切り替えるのはまだ早い。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（750 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 18 段目: 壁の並走比較ハーネス（2026-11-23）

`wallParity.test.ts` に WallSequence と WallDirectorAdapter を同じ dt で回す並走比較テストを追加した。テストは合計 **752 件**（新規 2 件）。定数の一致に加え、実行時の Grab → Rise → Throw → Slam の到達時刻が 6 フレーム以内で一致すること、同じ経過秒で彼女の位置が壁の前に収まることを固定した。

- **目的**: `?animpose` の壁の場面を WallDirector 側へ載せ替える前に、進行タイミングがズレていないことを数値で担保する。画の前に check できるようにした。
- **まだ差し替えていない**: main.ts は WallSequence のまま。並走テストは通ったが、`EnemyBrain` + `EnemyFigure` を WallDirector の敵として渡す配線と手首 IK（TargetRig）の結線は未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（752 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 19 段目: Feel の小さな演出（HitStop / CameraShake、2026-11-23）

壁の結線待ちの間、並行して進められる Feel/ に着手した。`Feel/HitStop.cs`（143 行）と `CameraShake.cs`（126 行）を `src/game/feel/` へ移した。テストは合計 **762 件**（新規 10 件）。

- **HitStop**: 当たった瞬間だけ timeScale を 0 にする。復帰は unscaled 秒で測り、連打では残り時間の長い方を採用する。止める前の timeScale を記憶し、ポーズ中・タイトル中は書き戻さない（ヒットストップ中に Esc を押してもメニューが開いたまま再開しない）。Unity の Time.timeScale / PauseMenu / TitleGate 依存は `HitStopEnv` の getter で受け取る。
- **CameraShake**: 前フレームで足したオフセットと回転を毎フレーム先に戻してから、新しい揺れを足す（累積でカメラが飛ぶのを防ぐ）。複数要求は「振幅は大きい方・残りは長い方」。揺れは PerlinNoise（C# の `Mathf.PerlinNoise` 相当を自前実装）でフレームレート非依存。上下は `VerticalScale=0.6` で抑制、傾きは `RotationPerMeter=45°`。
- **はまりかけた点**: なし（一発で通った）。
- **まだ無い**: Feel/ の残り（GroundMountAttack 58KB / HeldBellyPunchDirector 51KB / GroundHaulUp 38KB / PinballDirector 29KB / ProceduralSfx 32KB / GrappleHandOff 10KB など）。壁の結線も未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（762 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 20 段目: 足音・着地音・被弾フラッシュ（2026-11-23）

`Feel/FootstepSfx.cs`（162 行）と `HitFlash.cs`（201 行）を `src/game/feel/` へ移した。テストは合計 **770 件**（新規 8 件）。

- **FootstepSfx**: 足音はタイマーではなく歩行の接地で鳴らす（速度で音量 0.45→1、左右でピッチ 1.03/0.97）。倒れたときの着地音は、体が床に着いた通知で鳴らし、同時に `CameraShake(0.05*strength, 0.14)` をかける。通知が来なければ `BodyDropDelay=1.6` 秒で代用する。ダウン中に 2 回鳴らさない。
- **HitFlash**: 被弾で画面の縁が赤くにじむ。ビネットは中央 55% を完全透明にした「四角い枠」で、円にすると左右が薄くなるのを防ぐ。アルファは `SmoothStep(InverseLerp(0.55,1.02,r))^2`。連打では濃い方を採用（足し算しない）。`FadeSeconds=0.40` の 2 乗減衰を unscaled 秒で進めるのでヒットストップ中でも消える。IMGUI の代わりに `alpha` / `tint` / ビネット画像を返す形にした。
- **はまりかけた点**: なし。
- **まだ無い**: `EnemyReaction`（319 行）と Feel/ の大半（GroundMountAttack / HeldBellyPunchDirector / GroundHaulUp / PinballDirector / ProceduralSfx など）。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（770 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 21 段目: 敵の被弾リアクション（EnemyReaction、2026-11-23）

`Feel/EnemyReaction.cs`（319 行）を `src/game/feel/enemyReaction.ts` へ移した。テストは合計 **777 件**（新規 7 件）。

- **怯み段階の重み**: None 0（無反応）/ Small 0.5 / Medium 1.0 / Large 1.6 / GuardBreak 2.0。死亡時は 2.4 を採用。
- **フラッシュ**: 怯みが強いほど白く飛ばす（HDR の gain 1.2→2.4、FlashColor 既定は白）。unscaled 0.08 秒で戻すのでヒットストップ中でも消える。three.js ではマテリアルの `emissive` を書き換える。
- **つぶれ**: Medium で y=0.86 / xz=1.08（`1 - 0.14*w` / `1 + 0.08*w`）。死亡時は 2.5 倍に強く、戻りも 2.5 倍遅い。戻りは smoothstep（等速だとゴムっぽく見えない）。
- **ノックバック**: 彼女の反対方向へ `0.06 * weight` を 1 回だけ瞬間移動。真上に重なって方向が定まらない場合は押さない。
- **はまりかけた点**: テストの浮動小数点（0.012*10 が 0.1199... になり戻り切らない）と死亡時 weight 2.4 の期待値（0.664）を直した。実装は変更なし。
- **まだ無い**: Feel/ の大半（GroundMountAttack / HeldBellyPunchDirector / GroundHaulUp / PinballDirector / ProceduralSfx / GrappleHandOff など）。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（777 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 22 段目: 拘束の引き渡し（GrappleHandOff、2026-11-23）

`Feel/GrappleHandOff.cs`（232 行）を `src/game/grappleHandOff.ts` へ移した。テストは合計 **786 件**（新規 9 件）。

- **事前判定**（`DecideAfterCombo`）: `Chance=0.35` で抽選、`>=0.99` なら必ず通る。受け取り候補は「彼女の正面側（`Dot(forward, offset) > 0.05`）・`Range=2.5m` 以内・起きていて空き・怯み中でない」。コンボ役は `Chance<0.99` のとき除外する。
- **実行**（`TryChain`）: 事前判定の結果を使い、`PlayerGrapple.handOff(best, kind, shove: true)` を呼ぶ。種類は `Pin` / `Back` の 50%（`forceKind` で固定可）。渡せたら captor が差し替わり、もがきの進捗はやり直しになる。
- **押さえつけの膝後**（`TryPinChain`）: 彼女の背後（`forward <= -BackGrabStandoff`）にいる敵を探し、`tryStartPinHandOff` を呼ぶ。死亡・ダウン・腹ゲージ満タンでは呼ばない。
- **はまりかけた点**: テストのフェイク敵に `position` が無く、`PlayerGrapple.grabSpot` で落ちた（Unity では `transform.position` と `pos` が同じ）。`position` を追加した。readonly の `isRising` は `Object.defineProperty` で差し替えた。
- **まだ無い**: Feel/ の大半（GroundMountAttack / HeldBellyPunchDirector / GroundHaulUp / PinballDirector / ProceduralSfx など）。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（786 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 23 段目: 二体がかりのカメラ（WallSplitCamera、2026-11-23）

`Feel/WallSplitCamera.cs`（130 行）を `src/game/feel/wallSplitCamera.ts` へ移した。テストは合計 **793 件**（新規 7 件）。

- **3 モード**: `Angle`（既定 6°・距離 1.55m）/ `Front`（角度 0）/ `Hold`（壁押さえつけの Mid + PinOffset `(-2.25, 0.47, -1.75)` をそのまま使う、カットなし）。起動引数の代わりに設定値を渡す。
- **狙い**: 彼女の胸（高さ 1.05m）を 70%、拘束役とアシストの胸（1.02m）を 15% ずつ混ぜる。二人の横の広がりが 1.6m を超えると `0.35*(spread-1.6)` だけ引く（画面端で切れないように）。3 人がかりでは `extraDistance` を上乗せ。
- **斜め方向**: 拘束役と反対のアシスト側から見る（打つ腕が手前に来て腹パンが読める）。`lateralShift` で三人目の側へ画を寄せる。
- **はまりかけた点**: なし。
- **まだ無い**: `HeldBellyPunchDirector`（51KB）/ `PinballDirector`（29KB）/ `ProceduralSfx` / `GroundMountAttack` など。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（793 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 24 段目: 腹パン演出の状態機械（HeldBellyPunchDirector、2026-11-23）

`Feel/HeldBellyPunchDirector.cs`（1168 行）と `.HandOff.cs`（104 行）のうち、**状態機械の骨組み** を `src/game/heldBellyPunchDirector.ts` へ移した。テストは合計 **800 件**（新規 7 件）。

- **Phase**: Idle / WaitingThrow / Combo / HandOffWait / Finisher / Collapse / FinisherDodge（フラグの組み合わせではなく 1 つの値で持つ）。
- **流れ**: 背後拘束開始で `ThrowDelaySeconds=1.6` 秒待つ → 2.5m 以内の正面の敵に投げを発注 → 命中イベントを 5 回数える → HandOffWait → カメラが通常に戻ってから `GrappleHandOff.TryChain()` → 渡せれば引き渡し、渡せなければ拘束継続。継続時は 8m 以内の敵の追撃を 0.6 秒控えさせ、`RestartCooldownSeconds=3.0` 秒で投げ待ちへ戻る。
- **既定値**: 5 発 / FacePunchChance 0.5 / 間隔 0.68 / HitPose 0.80 / FistHold 0.24 / MaxAttempts 8 など、C# の定数をそのまま保持。
- **まだ無い**: 本体の残り（カメラ演出 `Camera.cs`、攻撃の発注・当たり判定の詳細 `Attack.cs`、トドメ / グロッキー / 崩れ落ち、約 900 行）。命中は `onHit()` を外部から呼ぶ形にしていて、`EnemyBrain.Strike` との結線は未完了。
- **はまりかけた点**: テストで `stats.position` を `Vec3.set()` しようとしたが、拡張ベクトルには `set` が無い。代入に変更した（実装は変更なし）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（800 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 25 段目: 腹パン中のカメラ構図（HeldPunchCamera、2026-11-23）

`Feel/HeldBellyPunchDirector.Camera.cs`（153 行）の計算部分を `src/game/heldBellyPunchCamera.ts` へ移した。テストは合計 **807 件**（新規 7 件）。ThirdPersonCamera の `Push*` / `Hold*` 呼び出しは Env に委ね、ここでは純粋な値（距離倍率・ピボット・ピッチ・ヨー・横オフセット）だけを計算する。

- **腹 / 顔で別のカメラ**: 腹 0.27m 倍・ピッチ -4°・ヨー -32°、顔 0.22・1.5°・-36°。当たった瞬間に 5% 寄り、疲労でさらに 4% 寄る。
- **横オフセット**: 彼女の x に `FacingSign * 0.15 * (距離倍率 / 0.32)`（顔は 0.30 * (0.22/0.31)）。寄るほど同じオフセットでも画面内のずれが大きくなるので距離倍率に比例させる。
- **ピボット**: 基本 0.34 + 決めの持ち上げ 0.03 - (折れ 0.05 + 疲労 0.02 + だらり 0.04 - 持ち上げ 0.015)。
- **決めの全身ショット**: `finisherShotBlend` で距離 0.27 → 0.42 へ引き、ピボット -0.12・ピッチ -6° を足す（抱え上げで足が画から落ちないように）。
- **はまりかけた点**: テストのピボット計算で `-(0.05+0.02+0.04-0.015)` の符号を誤り、期待値 0.255 としたが正しくは 0.275 だった。テストを直した（実装は変更なし）。
- **まだ無い**: 攻撃の発注 `Attack.cs` / トドメ / 崩れ落ち、`PinballDirector`、`EnemyBrain.Strike` との結線。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（807 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 26 段目: 腹パンの段の表と発注（HeldBellyPunchAttack、2026-11-23）

`Feel/HeldBellyPunchDirector.Attack.cs`（396 行）のうち、**連撃の段の表と発注に必要な純粋関数** を `src/game/heldBellyPunchAttack.ts` へ移した。テストは合計 **817 件**（新規 10 件）。

- **段の表**: 腹の強さ `[0.82, 0.96, 1.12, 0.78, 1.48]`、顔 `[0.92, 0.92, 1.05, 0.85, 1.25]`（4 発目で一度戻して 5 発目が最大）。間隔 腹 `[0.30, 0.30, 0.72, 0.45]` / 顔 `[0.40, 0.40, 0.85, 0.50]`（3 発目の前の休符）。振りかぶり 腹 `[0.75, 0.78, 0.85, 0.72, 1.30]` / 顔 `[1, 1, 1.08, 1, 1.30]`（顔は弧が短くならないよう縮めない）。基準インターバル 0.68 秒。
- **押し込み秒**: 強さに連動（0.80〜1.18 倍）、トドメの腹は 0.48 秒。顔は常に一定。
- **立ち位置**: 彼女の前方へ standOff（投げ 0.82m / 腹 0.85m / 顔 1.05m、下限 0.70m）。ベルトなので z は彼女に合わせ、前後の x だけで決める（z をずらすと向きだけ残って拳が 0.33m 届かなくなる、実測）。
- **腕の選択**: 1 発目はカメラから遠い腕、2 発目から左右交互（`farSideLeft ^ (hits % 2 == 1)`）。
- **はまりかけた点**: テストの `gapAfter` のインデックス（休符は landedHits=3）、0.6 下限、腕の符号を誤った。いずれも C# の式に合わせてテストを直し、実装は変更なし。
- **まだ無い**: 位置合わせコルーチン `PlaceThenAttack`、`BeginOrderedAttack` から `EnemyBrain.TryStartTagPunch` を呼ぶ結線、トドメ、PinballDirector。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（817 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 27 段目: 挟み撃ちのピンポン（PinballDirector、2026-11-23）

`Feel/PinballDirector.cs`（649 行）のうち、**開始判定・受け止めタイミング・ラウンド進行** を `src/game/pinballDirector.ts` へ移した。テストは合計 **827 件**（新規 10 件）。判定ルールは既存の `PinballRules` / `PinballTiming`（Core 移植済み）を使う。

- **定数**: CatchLead 0.63 秒（PushContact 0.13 + flight 0.33 + follow 0.17）/ 抽選は 1 秒に 1 回 / 拘束解けてから 1.5 秒のグレース / 起点の胸突きタイムアウト 2.5 秒 / 立ち位置 1.0m（ジャブ 1.25m の内側）/ 挟み撃ち 4 発。
- **開始**: 彼女から 0.9〜2.0m の前後に敵がいて、確率判定に通ると開始。後ろの敵を拘束し、前の敵を 1.0m へ置いて胸突きを発注する。`EnemyRegistry.All` / `EnemyPhase` の条件は C# どおり。
- **受け止め**: `PinballRules.judge(time, catchAt, round)` が `InWindow` のときだけ脱出でき、1 ラウンドに 1 回だけ入力を受け付ける。
- **ラウンド**: 開始の胸突き命中でラウンド開始。0.9 秒ごとに前後へ `grapple.handOff(next, kind, true)` で受け渡し、最後のラウンドで挟み撃ちへ入る。
- **はまりかけた点**: `nextAllowed` の初期値を Infinity にしていたため開始しなかった。C# は Start で `Time.time + 4` にするので、初回 update で 4 秒後に設定するよう修正した。テストのフェイク敵が `place()` で位置を更新していなかったのも直した。
- **まだ無い**: `Sandwich()` / `FinishPunch()` / `StepIn()` / `TryStartBlow()` の本体（約 250 行）、入力の `InputReader`、`ThirdPersonCamera` への構図適用。`EnemyBrain.Strike` との結線も未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（827 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 28 段目: 挟み撃ちの締め（PinballFinish、2026-11-23）

`Feel/PinballDirector.cs` の残り（Sandwich / StepIn / FinishPunch / FinishOnHit / FinishFallback）を `src/game/pinballFinish.ts`（定数・判定）と `src/game/pinballDirector.ts`（毎フレーム進行）へ移した。テストは合計 **832 件**（新規 5 件）。

- **挟み撃ち**: 掴んでいない方が殴る（後ろに掴まれていれば前）。4 発交互に、命中後 0.30 秒の折れを見せてから殴った側へ `grapple.handOff(kind, shove: true)` で突き渡す。0.75 秒待って次の一発。命中が無ければ 1.4 秒で諦める。
- **詰める位置**: 彼女の横 1.0m（OpeningStandOff）。位置と向きを同じ `SmoothStep(t/0.25)` で 0.25 秒かけて補間する（毎フレームの現在値を起点にすると向きが指数的にしか追従しない）。
- **締め**: 前の敵が 1.25 倍の windup で構え、1.6 秒以内に命中すれば `grapple.release()` して前へうつ伏せダウン。当たらなければ保険（`AttackLibrary.Heavy()` を id=`pinball_finish` / damage 12 / partDamage 26 / heldBelly 26 にして `ReceiveHit`）で倒す。
- **逃げ**: 受け止め成功で `grapple.release()` し、前後の敵に flinch 14 の light を当てて離す。
- **はまりかけた点**: import の置換漏れで TypeScript が新規定数を見つけられなかったのと、`SandwichBlows` を二重 export したのを直した（コンパイル時に検出）。
- **まだ無い**: `InputReader` / `ThirdPersonCamera` への構図適用、`BurstShots`（撮影用）、`EnemyBrain.Strike` との結線。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（832 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 29 段目: 手首ロックの引き寄せ（WristPullDirector、2026-11-23）

`Feel/WristPullDirector.cs`（250 行）を `src/game/wristPullDirector.ts` へ移した。テストは合計 **840 件**（新規 8 件）。

- **定数**: 構え 0.9 秒（輪を割る猶予）/ 頭突きの窓 0.16 秒 / 押し返された敵のよろけ 0.9 秒 / 再試行 0.4 秒 / 届く距離 `WristPullReach=2.30m`。
- **開始**: 輪が付き、拘束中・手渡し中・ダウン・死亡でないとき、正面（Dot>0）で `PinMinDistance` 〜 2.30m にいる最も近い敵（道具役は除外）に `tryStartWristPull(0.9)` を発注する。候補が無ければ 0.4 秒後に再試行。
- **頭突きの押し返し**: 掴む瞬間の手前 0.16 秒以内に攻撃入力で成功。1 回の引き寄せにつき 1 度だけ受け付け、早すぎる入力でもその一回を使い切る。成功すると敵を 0.9 秒よろけさせ、1.2 秒あける。
- **はまりかけた点**: テストのフェイク敵に `isPreparingWristPull` が無く、`tickPull` の先頭で puller が消えていた。フラグを追加した（実装は変更なし）。
- **まだ無い**: 検証用の `ArrangeTestPuller` / `-wristpulltest` / `-wristpullcounter`、`InputReader` の実配線。WallDirector の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（840 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 30 段目: 手首ロックの見た目（WristLockVisual、2026-11-23）

`Feel/WristLockVisual.cs`（80 行）を `src/game/feel/wristLockVisual.ts` へ移した。テストは合計 **844 件**（新規 4 件）。

- 両手首に光る輪（Cylinder を 0.16×0.03×0.16 にしたもの）を置き、間を 0.02 半径の棒でつなぐ。色は `(0.25, 0.85, 1)`、発光 `(0.15, 0.65, 1)` の 2 倍。
- 表示は `PlayerWristLock.IsLocked` かつ `CharacterAnimator.Rig.Ready` のときだけ。棒は Y 軸を手首間の方向へ向け、長さは距離の半分。手首が重なっても破綻しない。
- **はまりかけた点**: なし。
- **まだ無い**: Feel/ の大半（GroundMountAttack 58KB / GroundHaulUp 38KB / ProceduralSfx 32KB / HeldBellyPunchDirector 本体のトドメ）、腹パンの位置合わせコルーチン、壁の差し替え。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（844 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 31 段目: 効果音の定義と波形の共通部（ProceduralSfx、2026-11-23）

`Feel/ProceduralSfx.cs`（807 行）のうち、**SfxId 列挙・音量表・ピッチ揺らぎ・波形生成の共通部** を `src/game/feel/proceduralSfx.ts` へ移した。テストは合計 **853 件**（新規 9 件）。実際の再生（AudioClip / AudioSource）は Web Audio の注入に委ねる。

- **SfxId 15 種**: Swing / Impact / Guard / Stagger / Break / Tell / TellHeavy / Pipe / Step / BodyDrop / Clear / HurtSmall / HurtLarge / HurtBelly / WallSlam。
- **音量表**: Swing 0.38（広帯域ノイズなので 3dB 下げて打撃を前に出す）/ Impact 0.95 / WallSlam 1.35 / Step 0.30 / HurtBelly 0.80 など。
- **ピッチ揺らぎ**: Step ±0.09 / Swing ±0.07 / Impact ±0.05 / Stagger ±0.04 / 声 ±0.05 / 他 0。同じサンプルの連打に聞こえないようにする。
- **波形の共通部**: 44.1kHz・ピーク 0.9・2D/3D ボイス 6/4。決定論的ノイズ、1 次ローパス `1-exp(-2π*cutoff/44100)`、バンドパス（high と low=0.35×cutoff）、ピーク正規化（ゲインは 8 で頭を押さえる）。
- **はまりかけた点**: テストの正規化で 1e-7 の無音入力を 8 倍期待したが、C# のほぼ無音判定で scale=1 になる。0.01 の入力に直した（実装は変更なし）。
- **まだ無い**: 各効果音の実際の波形生成（約 500 行）と Web Audio への再生結線。Feel/ の大半（GroundMountAttack / GroundHaulUp / HeldBellyPunchDirector のトドメ）も未移植。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（853 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 32 段目: 腹パンの位置合わせと発注（HeldBellyPunchPlacement、2026-11-24）

`Feel/HeldBellyPunchDirector.Attack.cs` の `PlaceThenAttack` / `BeginOrderedAttack` / `CanContinuePlacement` を `src/game/heldBellyPunchPlacement.ts` へ移した。テストは合計 **860 件**（新規 7 件）。コルーチンは `src/game/coroutines.ts` のジェネレータで C# と同じ構造（stop は finally を走らせない）。

- **CanContinuePlacement**: 背後拘束が続いている間だけ true。起点の投げは `thrower == enemy` のときだけ、コンボ中は Phase が Combo/Finisher のときだけ。
- **PlaceThenAttack**: `0.08 + dist*0.10` 秒（0.10〜0.30）かけて位置と向きを同じ SmoothStep で補間し、着いたら発注する。トークンが埋まっていても 0.5 秒だけ待つ。拘束が解けたら中断して発注しない。
- **BeginOrderedAttack**: 起点は `tryStartHeldThrow(positioned: true)`。打撃は `setTagRest(0)` → `stayPlanted(2.6)` → 左右交互・段の表の強さ/windup で `tryStartTagPunch`。トドメは windup 1.38（顔）/1.48（腹）、強さ 1.45/1.88。
- **はまりかけた点**: テストのフェイク敵に `position` が無く `PlayerGrapple.grabSpot` で落ちた。追加した（実装は変更なし）。
- **まだ無い**: HeldBellyPunchDirector 本体（State Machine）との結線、Feel/ の大半（GroundMountAttack / GroundHaulUp / トドメ / ProceduralSfx の波形本体）、壁の差し替え。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（860 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 33 段目: 腹パンの位置合わせを状態機械へ結線（2026-11-24）

`HeldBellyPunchDirector` の `tryOrderThrow` / コンボ中の次の発注を `HeldBellyPunchPlacement`（`placeThenAttack` / `beginOrderedAttack`）へ結線した。テストは合計 **860 件**（この段は既存テストを結線に合わせて更新）。

- **Env を拡張**: `PlacementEnv`（`dt` / `time` / `extendHitTimeout`）を継承し、`coroutines`・`cameraOnHerRight` を追加。`update()` からコルーチンを進める。
- **起点の投げ**: 彼女の正面（`Dot(forward, offset) > 0.05`）で 2.5m 以内の敵を選び、トークンを確保してから 0.82m の位置へ 0.25 秒ほど歩かせて `tryStartHeldThrow(true)` を呼ぶ。
- **コンボ中**: `GapAfter` の秒数ごとに次の一発を発注する（0.30 / 0.30 / 0.72 / 0.45 秒、4 発目の前が休符）。位置合わせが終わったら `beginOrderedAttack` で左右交互・段の表の強さ/windup を渡す。
- **はまりかけた点**: 正面判定を x 軸決め打ち（`dx > 0.05`）にしていたため、z 方向にいる敵を選べず Combo に入らなかった。`stats.forward` との Dot に直した。ほかはテストのフェイク敵に `position` / `place` / `lockForHandOff` / `setTagRest` が無く落ちたのを追加した。時間を 2 秒まとめて進めると `HandOffWait` の 1 秒を通り過ぎるため、テストを 0.1 秒刻みに直した。
- **まだ無い**: Feel/ の大半（GroundMountAttack / GroundHaulUp / ProceduralSfx の波形本体 / HeldBellyPunchDirector のトドメ）、壁の差し替え。画での確認も未実施。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（860 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 34 段目: 馬乗りの状態と姿勢値（GroundMount、2026-11-24）

`Feel/GroundMountAttack.cs`（1167 行）のうち、**状態機械と姿勢用の純粋な値** を `src/game/feel/groundMount.ts` へ移した。テストは合計 **870 件**（新規 10 件）。カメラ候補の全探索（FaceVisibility 依存、約 600 行）は対象外。

- **Beat 8 段**: Idle / Approach / Mount / Roll / Windup / Strike / Recover / Dismount。定数 MaxPunches 5 / EscapeInputs 6 / RemountDelay 2.5 / FeetRadius 1.02 / OverlapLift 0.31。
- **Progress / Fear**: Approach は移動距離で割る、他は duration。恐怖はうつ伏せの Mount では 0、Windup/Strike/Recover で 1、Dismount で戻る。Mount 以降は起き上がりを止める（引き起こしも含む）。
- **ロール・反動**: ShoulderRoll は Progress の 0.20→0.77、RollProgress は 0.28→0.92 を 1.5 乗。反動は start→peak で立ち上がり peak→end で消える山、疲労（打数/5）で 1.0→1.25 倍。頭・胸・腕・脚の各係数を C# どおり保持。
- **溜めと打ち込み**: Cock / Drive は Windup / Strike / Recover で切り替わり、Recover は `Progress/0.80`。腕の振りかぶりは 2 発目以降 OverlapLift から始まり、5 発目のあとは次の腕を起こさない。
- **はまりかけた点**: テストで Recover の Drive を 0 と期待したが、`1 - SmoothStep(0,1, 0.4/0.8) = 0.5` が正しい。期待値を直した（実装は変更なし）。
- **まだ無い**: カメラ候補の全探索、`GroundHaulUp`、GroundMountAttack 本体の状態遷移を EnemyBrain / CharacterAnimator に結線する層。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（870 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 35 段目: 引き起こしの状態と姿勢値（GroundHaul、2026-11-24）

`Feel/GroundHaulUp.cs`（773 行）のうち、**状態機械と姿勢用の値** を `src/game/feel/groundHaul.ts` へ移した。テストは合計 **883 件**（新規 13 件）。カメラ検索・音・顔演出は対象外。

- **Beat 6 段**: Idle / Approach / Grab / Haul / Release / Settle。定数 EscapeInputs 6 / Grab 0.70 / Haul 2.20 / Release 0.50 / Settle 0.40 秒、頭の向こうへ 0.40m 立つ。
- **流れ**: 2.2m 以内の敵が Chance 0.35 で引き起こしを選ぶ（`-haultest` で強制）→ Approach → Grab（かがみ・手首と裾を掴む、腕を 0.60 まで浮かせる）→ Haul（2 段の引き上げ、0.58 で 2 回目の「ぐいっ」、仰向けは抱え直す）→ Release → Settle（BackGrabStandoff へ回り込む）。
- **もがき**: 6 回で振りほどいて active が切れる。怯みパルス 4/s・ぐいっ 5.5/s で減衰。Grab 以降は彼女が自分で起き上がれない。
- **姿勢値**: Crouch / Lean / Grip / Lift / ArmPull / EmbraceWeight / PullAnchor の高さを C# の式どおりに保持。腕を先に上げて体を遅れて付かせる。
- **はまりかけた点**: テストで Grab の ArmPull を 0.60 と期待したが u=0.70 では 0.6*SmoothStep(1/3)=0.156、Release の Grip も u=0.5 では 0.5 が正しい。期待値を直した（実装は変更なし）。
- **まだ無い**: カメラ検索・顔の間合い維持・HaulUpPose への結線、GroundMountAttack の状態遷移の結線、ProceduralSfx の波形本体。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（883 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 36 段目: 効果音の波形合成（SfxWaveforms、2026-11-24）

`Feel/ProceduralSfx.cs` の波形合成（各 `Build*` と `Finish` / `FadeEdges` / `Normalize`）を `src/game/feel/sfxWaveforms.ts` へ移した。テストは合計 **899 件**（新規 16 件）。出力は 44.1kHz の `Float32Array` で、Web Audio の `AudioBuffer` にそのまま渡せる。

- **補助**: `NewBuffer(seconds)`、`FadeEdges`（両端を 0 にしてクリックを消す）、`Normalize`（ピーク 0.9、ゲイン上限 8）。
- **波形 12 種**: Swing（4200→700Hz の掃引ノイズ）/ Impact（120→72Hz + クラック）/ WallSlam（62Hz + 41Hz サブ + パネル）/ Guard（1.1kHz ローパス + 150Hz）/ Stagger（650Hz ローパス）/ Break（90→48Hz）/ Pipe（486/1147/1723/2419/3187Hz の非整数倍音 + カキン + 胴鳴り）/ Step（60ms、胴鳴りなし）/ BodyDrop（88→42Hz、0.45 秒）/ Tell / TellHeavy（帯域を上へ掃引 + 踏み込み）/ Clear（ドミソ 3 音）。
- **Hurt\*** は録音素材（hurt_small / large / belly）なので合成しない。`buildAllWaveforms()` は声以外の 12 種を返す。
- **はまりかけた点**: なし（長さ・ピーク・RMS・決定論性を一発で検証）。
- **まだ無い**: Web Audio API への再生結線（AudioContext / GainNode / ボイスプール）、`TryMeasure` / `TryMeasureMix` の移植、GroundMount/GroundHaul の状態遷移の結線。壁の差し替えも未完了。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（899 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 37 段目: 効果音の再生（WebAudioSfx、2026-11-24）

`Feel/ProceduralSfx.cs` の**再生側**（声のプール・音量の掛け方・3D 音源・検証用の測定）を `src/game/feel/webAudioSfx.ts` へ移した。波形そのもの（36 段目）と音量・ピッチ揺らぎの表（31 段目）はそのまま使う。
`AudioContext` は最小の口（`SfxAudioContext`）として注入するので、テストは偽物で受けられ、ブラウザは `createBrowserSfx()` で `new AudioContext()` を渡す。テストは合計 **938 件**（新規 10 件）。
別セッションが並行して進めた分（11〜36 段目）と、私が書いた `tests/game/enemyBrainAttack.test.ts`（攻撃の抽選・予備動作・判定・投げ・押さえつけの回り込み、29 件）が重なっている。後者は 11 段目のテストと内容が近いが、独立に期待値を出してあるので回帰テストとして残した。

- **再生**: 最終音量 = `Clamp01(volume) × 音ごとの基準 × Clamp01(MasterVolume 0.4)`。ピッチは音ごとの揺らぎ（Step ±9% / Swing ±7% / Impact ±5% …）を掛けて 0.5〜1.6 に丸める。声は 2D 6 本を順に使い回す。
- **3D**: `playAt(位置)` は線形減衰（2〜24m、ドップラー無し）の音源 4 本を順に使い回す。`playOn(音源)` は呼び出し側が持つ位置つきの音源（敵の声は 1.6〜22m）。
- **被弾の声**: 録音素材は `loadVoice`（`decodeAudioData` の結果）で渡す。無ければ鳴らさない。鳴らした瞬間に `hurtVoicePlayed`（種類・素材・高さ）を通知する（表情が口の開きを声に合わせる）。
- **測定**（`tryMeasure` / `tryMeasureMix`）: 長さ・ピーク・明るさ（ゼロ交差率）・RMS、2 音を重ねた合成ピーク・RMS（1.0 を超えると音割れ）。
- **はまりかけた点**: なし（偽の `AudioContext` で、音量・ピッチ・位置・声の順番・測定を一発で検証できた）。
- **まだ無い**: ブラウザでの実聴（autoplay ポリシーで、最初のユーザー操作のあとに `resume` が要る）、`main.ts` への結線（`EnemyBrain` の `sfx` / `PlayerGrapple` の `playSfx` / `WallDirector` の `sfx` に繋ぐ）、録音素材の読み込み。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（938 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 38 段目: プレイヤーの攻撃と踏み込み（PlayerCombat + PlayerMotor.Lunge、2026-11-24）

`PlayerCombat.cs`（686 行）を `src/game/playerCombat.ts` へ、`PlayerMotor` の**踏み込み（Lunge）**を `src/game/playerMotor.ts` へ移した。テストは合計 **957 件**（新規 19 件）。
入力（`CombatInput`）・敵の登録簿（`enemies()`）・アニメータ・モーター・拘束・手首ロック・時計は注入する。`PlayerCombat` 自身が `CharacterAnimator` の `CombatView`（`isAttacking` `currentAttack` `aimDistance` `attackStarted`）を満たす。

- **攻撃の受付**: 手首ロック中は攻撃ではなく輪を割る入力 → 死亡 → ダウン → 拘束中（拳を突き出したまま固まらないよう打ち切る）→ 解除の直後 0.12 秒は、もがきの連打を攻撃として拾わない（先行入力にも積まない）→ 攻撃中は進行 + 先行入力。
- **3 段コンボ**: 弱は 右 → 左 → 強（Heavy）。受付は「攻撃秒 + 0.45」。時間が空くと 1 段目へ戻る。強・崩しは必ず 1 段目扱い。段数は姿勢の左右反転（`ComboStep`）と、当たりを取る手（2 段目は左手）に効く。
- **先行入力**: 硬直中に押した攻撃を 1 つ覚える。**押してから 0.15 秒だけ**で、攻撃の序盤に押した分は捨てる（終わり際に押した分が、空いた最初のフレームで出る。Unity と同じ）。段数も一緒に持つ（古い段数が強攻撃へ漏れない）。
- **踏み込み**: 相手までの距離 − 0.90m を、攻撃ごとの上限まで（弱 0.38m）。相手がいなければ既定。足が体の下へ戻る（0.22 秒）まで次を受け付けない（足が床を滑らない）が、コンボ受付の間は待たずに繋ぐ。
  モーター側は 発生までの残り時間で刻み、怯んだら止まり、掴まれたら残りを切る。踏み込み量（`lungeTravel`）は姿勢が足を床に残すのに読む。
- **オートエイム**: 攻撃の出始めに 2.2m 以内の一番近い敵へ向く（上限 70°）。ベルトの 1 列では背後の敵へ半端に振り向かない。
- **当たり**: 発生の瞬間に拳の位置で取る。相手は縦のカプセル（半径 0.24 + 拳 0.12 = 0.36）で、高さは膝（+0.25）〜頭（+1.60）。**当てるのは 1 体だけ**（拳の軸に一番近い体。複数に当てると「連打」に聞こえた）。VRM 読み込み前は `attackOrigin` で代用。
- **はまりかけた点**: 先行入力のテストで、攻撃の序盤に押した分が 0.15 秒で捨てられて、出ないと思った。Unity も同じ作りなので、期待値のほうを「終わり際に押す」に直した（実装は変更なし）。
- **まだ無い**: 入力（`InputReader`: キーボード・ゲームパッド）、画面（`main.ts`）への結線、`CombatFeel` へのヒットの繋ぎ。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（957 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 39 段目: 入力（InputReader、2026-11-24）

`InputReader.cs`（309 行）を `src/game/inputReader.ts` へ移した。Unity の新 Input System / 旧 Input Manager の代わりに、**ブラウザのキーボード・マウス・ゲームパッド**を読む。テストは合計 **971 件**（新規 14 件）。`PlayerCombat` の `CombatInput` をそのまま満たす。

- **キーボード**: J = 弱 / K = 強 / L = 崩し / R = リスタート / G = ゴッド / P = 押さえつけ確認 / Space = レバガチャ、移動は WASD・矢印。「押された瞬間」（`wasPressedThisFrame`）は、`beginFrame()` と `endFrame()` で挟んで作る（キーリピートは数えない）。ウィンドウを離れたら（blur）押しっぱなしを全部離す。
- **ゲームパッド**（標準マッピング）: A = 弱 / X = 強 / Y = 崩し / スタート = リスタート。左スティックは遊び 0.2 を切って足し（ブラウザの軸は下が正なので y を反転）、キーボードと同時でも長さ 1 に丸める。右スティックはマウスと同じ桁になるよう 12 倍して視点へ足す。
- **マウス**: 移動量（`movementX/Y`）をフレームの間に積んで `endFrame` で捨てる。ホイールは上が正（ブラウザの `deltaY` を反転）。
- **自動検証用の強制入力**（URL クエリ = 起動引数）: `-holdmove` / `-holdright` / `-holdattack`（1.2 秒後に最初の予約、以降 1.6 秒ごとに 弱 → 強 → 崩し。種類が一致したときだけ消費し、押せない間は予約を保持）/ `-holdlight` / `-leftpunch` / `-holdmash`（0.11 秒ごと = 1 秒に約 9 回）/ `-attackinterval=`（0.05 以下は無視）。
- **注入**: イベントの受け口（`window` / テストの偽物）、ゲームパッドの取得、時計、ログ。`attach` / `detach` で購読を付け外しできる。
- **はまりかけた点**: なし。
- **まだ無い**: `main.ts` への結線（`PlayerCombat` に渡し、毎フレーム `beginFrame` / `endFrame` で挟む）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（971 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 40 段目: 戦闘の手触り（CombatFeel、2026-11-24）

`Feel/CombatFeel.cs`（257 行）を `src/game/feel/combatFeel.ts` へ移した。テストは合計 **981 件**（新規 10 件）。判定（`PlayerCombat` / `PlayerStats`）には干渉せず、イベントを見て**ヒットストップ・カメラ揺れ・SE**を出すだけ。移植済みの `CameraShake` / `HitStop` / `HitFlash` / `WebAudioSfx` を受け口（`CombatFeelEnv`）で束ねる。

- **こちらの攻撃**: 振ると風切り音。当てると打撃音・揺れ（0.06m / 0.16 秒）・ヒットストップ（0.065 秒）。直近の攻撃が Heavy なら揺れ ×1.4、止まり ×1.3（`HitLanded` に攻撃データが乗らないので、種別を覚えておく）。
- **被弾**: 重みは 小 0.75 / 中 1.0 / 大 1.35（揺れ 0.12m / 0.26 秒、止まり 0.07 秒に掛ける）。拘束中の顔パン（タッグ）は揺れを強め（×1.55）短く（×0.60）、止まりは 0.035 秒の短いもの。馬乗りで殴られている間は止まりを 0.025 秒に短くする。打撃音は大と顔パンだけ音量 1.0（他は 0.8）、のけぞり音 0.7。
- **声**: 腹は腹用（拘束中の腹パンは乱数で半々に強い被弾用）、顔は 小 → hurt_small / 大・崩し → hurt_large / 中は半々。**0.55 秒あけて**鳴らす（連続で殴られても「あっあっあっ」にしない）。
- **壁の演出**: 叩きつけ（揺れ 0.22 / 0.30 秒）、3 人がかりの 1 発ごと（重みで揺れ・止まり・フラッシュ。0.7 以上で画面の縁が光る）、二人がかりの締め（大きく揺れ、0.16 秒止まり、光る）。`wallFeel` を `WallDirector` の `feel` にそのまま渡せる。
- **まだ無い**: `main.ts` への結線（`PlayerCombat` / `PlayerStats` / `CameraShake` / `HitStop` / `HitFlash` / `WebAudioSfx` を `CombatFeelEnv` に繋ぐ）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（981 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 41 段目: カメラの寄り引き（CameraDirector、2026-11-24）

`Feel/CameraDirector.cs`（284 行）を `src/game/feel/cameraDirector.ts` へ移した。テストは合計 **989 件**（新規 8 件）。カメラ本体（`ThirdPersonCamera`）の `pushDistance` / `pushPivot` を押し込むだけで、距離そのものは触らない（ホイール操作は常に効く）。

- **当てた**: 0.90 倍に寄る（0.20 秒）。空振りでは何もしない。**殴られた**: 1.10 倍に引いて注視点を −0.10m（0.30 秒）。
- **Large 以上の怯み**（崩しを含む）: 被弾側では積まず、怯み側で強く引く（1.16 倍 / −0.18m、0.45 秒）。弱い引きも積むと、倍率の合成で弱い方が残ってしまうため。腹パンの連撃がカメラを動かしている間は、被弾・怯みの引きを積まない。
- **死亡**: 0.5 秒かけて引き（1.25 倍）と見下ろし（−0.85m）へ smoothstep で寄せ、**戻さない**。演出は時間で減衰する前提なので、死んでいる間は毎フレーム押し直す（窓は最低 1 フレーム。0 だと「即座に戻す」になる）。生き返ると解除。
- **まだ無い**: `ThirdPersonCamera` 本体（876 行）、`main.ts` への結線。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（989 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 42 段目: 三人称カメラ（ThirdPersonCamera、2026-11-24）

`ThirdPersonCamera.cs`（876 行）を `src/game/thirdPersonCamera.ts` へ移した。テストは合計 **1011 件**（新規 22 件）。Unity の `Transform` / `Camera` / `Physics` / `InputReader` は、**位置と向き（Unity 空間）を出すクラス**と注入する口（`CameraWorld`: 倒れているか・腰の位置・拘束の種類・球キャスト・投影・画角）に置き換えた。出力は `position` と `rotation` で、ホストが three.js のカメラへ写す（x 反転は `UTransform` の鏡像と同じ）。
カメラ演出（`CameraDirector`）の `CameraRig` と、腹パンの連撃（`HeldBellyPunchCamera`）の `pushFocus` / `holdFocus` は、この `pushDistance` / `pushPivot` / `holdFocus` に繋がる。

- **ベルトカメラ**: 見下ろし 14°・ピボットの高さ 0.86・距離 5.2。向いている方へ 1.8m 先回りして見る。デッドゾーン 1m は「望むカメラ中心（彼女 + 先回り）」に掛ける（彼女に掛けると、歩いている間だけ構図がずれる。実測）。
  ステージの端と関所で制限。ホイールで距離（ベルトの最短 3.8、最大 6）。`screenHalfWidth` は実際の投影から画面の端までの幅を測る（奥行きで映る幅が変わるため。0.5〜12m）。
- **演出倍率**: `pushDistance`（寄りは強い方・残り時間の長い方、引きは寄りが生きている間は無視、死亡の引きの間は寄りを受けない、0 秒は即座に戻す）、`pushPivot`（絶対値の大きい方）、`pushFocus` / `holdFocus`（毎フレーム呼んで保持。呼ぶのをやめると戻る）。減衰カーブは残り時間で 1、切れると 0（終わった瞬間に飛ばない）。
- **倒れ**: 倒れているあいだは ×1.12 引いて腰の高さ（0.62）を見る（追従も速くする）。**ベアハッグ**: 0.25 秒で ×1.32 引く。羽交い締めでは引かない。
- **固定ショット**: `requestCinematicShot(位置, 注視点, cut, fov, sharpness)`。入りは直前の画から補間（cut なら即座）、真上・真下を向く画でも up が定まる、終わると 0.35 秒で通常のカメラへ戻る（cut の画は戻りの補間なし）、画角は演出の fov へ寄せて終わると戻す。ホイールでショットの距離も変わる（最短 0.85 倍）。
- **マウス視点**（`beltMode = false`）: マウスで回せ、球キャストで手前に障害物があればその手前まで寄る（敵は障害物にしない）。
- **はまりかけた点**: `pushPivot` を 1 フレームに続けて呼ぶと、後の弱い要求が上書きしたように見えた。Unity も比べるのは「いま効いている（減衰済みの）オフセット」なので、フレームを進めて呼ぶのが正しい。テストの呼び方を直した（実装は変更なし）。
- **まだ無い**: `main.ts` への結線（three.js のカメラへ `position` / `rotation` を写す、投影・画角・球キャストを渡す）、顔の可視率ログ（`FaceVisibility` 側）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（1011 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 43 段目: 顔の可視率（FaceVisibility、2026-11-24）

`Feel/FaceVisibility.cs` を `src/game/feel/faceVisibility.ts` へ移した。テストは合計 **1036 件**（新規 25 件）。顔の周り 5 点が画面内か・敵の体に隠れていないかを、プリミティブ（球・カプセル・箱）との線分交差で数える。物理は使わない。

- **定数**: 縦横比 16:9、画面端の余白 3%、顔の半径 0.07m、顔のすぐ手前 0.10m は遮蔽に数えない、読める可視率 0.6、顔の向き 60° 以内、段階ごとの下限 `RequiredRatio` = 0.75 / 0.75 / 0.90 / 0.75。
- **測り方**: `measure` は可視率・画面内率・遮蔽されない率・遮蔽した敵の名前・顔の向きの角度・`readable` を返す。透けた敵（不透明度 0.5 未満）と非アクティブなパーツは数えない。`screenFaceSize` と `lensClearance` も移した。
- **テスト**: 満点・全遮蔽・背後・顔のすぐ手前・透け・5 点中 1 点だけ隠れる場合・画面外・後ろ向き・軸ごとにスケールが違う箱・線分同士の最短距離など。
- **まだ無い**: `main.ts` の簡易 `faceVisibility()` との差し替え（敵の体のプロキシは `EnemyFigure` の移植後）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（1036 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 44 段目: 遮蔽フェード（OcclusionFade、2026-11-24）

`Feel/OcclusionFade.cs` を `src/game/feel/occlusionFade.ts` へ移した。テストは合計 **1053 件**（新規 17 件）。敵が彼女とカメラの間に入ったときだけ透けさせる判定と不透明度の動きを移し、マテリアルの差し替えは `FadeRenderer`（復元・半透明化・強制非表示・表示切替）として注入する。

- **判定**（`isOccluding`）: カメラから 2.4m 未満なら彼女より奥でも遮蔽 / 彼女より奥は対象外 / 1.3m 未満は無条件 / 3.6m 未満かつ彼女までの 0.72 倍より手前は「手前の塊」/ それ以外は画面上の隔たりが、画面高 × lerp(0.46, 0.16, 比率) 未満なら遮蔽。
- **動き**: 0.10 秒で minAlpha 0.25 まで。壁ショットで手前に居る敵と馬乗りの攻撃役は即時、壁拘束中・馬乗り・拘束役／殴打役は近接フェードの対象外。壁の二人・三人がかりの敵は消さない。alpha 0.05 以下で強制非表示、フェード不可の描画は 0.55 を境に表示を切る。
- **FaceVisibility との接続**: `currentAlpha` を `BlockingFigure.currentAlpha` に渡せば、透けた敵は遮蔽に数えない。
- **まだ無い**: three.js のマテリアル側の `FadeRenderer` 実装と、敵ごとの結線（`EnemyFigure` の移植後）。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（1053 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 45 段目: 波の進行と画面ロック（EncounterDirector / BeltScreenLock、2026-11-24）

`EncounterDirector.cs` と `BeltScreenLock.cs` を `src/game/encounterDirector.ts` / `beltScreenLock.ts` へ移した。テストは合計 **1070 件**（新規 17 件）。敵は作り置きで、倒れた個体を `revive()` して次の一団に使い回す。

- **波の進行**: 開始時に最初のアリーナ（中心 X=-6）をロックして第一波を入れる。敵は画面右端の外から 1.6m 間隔で入り、彼女の目の前（2.2m 未満）には出さない。同じアリーナの次の波は全滅の 1.2 秒後。次が別アリーナなら、全滅でロックを外し、入場地点（次の中心 − 2m）まで歩くと次をロックして入る。
- **役割**: 背丈（同点は名前）で掴み役・道具役・打撃役を決め、`canPin` は掴み役から導く。
- **クリア**: 決められた波数（既定 アリーナ数 × 波数 = 10）を片付けるとステージクリア。ベストタイムを保存する（検証用の `-maxwaves` / `-screenspan` / `-hold*` / `-encountertest` / `-grappletest` では記録しない）。`-maxwaves=0` は無限。
- **画面ロック**: ロック中は歩ける幅をカメラの投影（`screenHalfWidth`）から毎フレーム測り直し（半幅 − 余白 0.5m、最低 0.2m）、カメラのゲートを ±0.5m に絞る。解除で制限を戻す。
- **差分**: Unity の `EnemyRegistry` 走査・`PlayerPrefs`・`ProceduralSfx`・起き上がりの確認ログ（`VerifyStanding`）は、`start(enemies)` / `storage` / `EncounterHost` の注入と呼び出し側に置き換えた。`EnemyWorld.onDied` から `onDied()` を呼ぶ。
- **まだ無い**: `main.ts` への結線（`WallSequence` の簡易な出し方との差し替え）。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 46 段目: タイトルとポーズ（TitleGate / PauseMenu、2026-11-24）

`TitleGate.cs` と `PauseMenu.cs` を `src/game/titleGate.ts` / `pauseMenu.ts` へ移した。テストは合計 **1082 件**（新規 12 件）。Unity の uGUI（Canvas / Text）は DOM 側の仕事なので、ここは**状態機械・文言・時間の止め方**だけを移し、入力は `PauseInput`（押されたフレームのフラグ）、時間は `TimeScaleHost` で注入する。

- **TitleGate**: `-title` を付けたときだけ出す（計測・撮影用の 13 個のフラグ、`-holdXXX` の接頭辞が付いていたら出さない）。生成で時間を止め、何か押されたら 0.3 秒でフェードして時間を戻す。`-titleshot` は 1 秒後に撮影を依頼し、2.2 秒後に自動で開始する。`skip()` は自動テスト用。ベストタイムは `ベスト m:ss.s`。
- **PauseMenu**: Esc で一時停止（時間 0）。再開時にヒットストップが残っていれば時間を 1 にしない。タイトル表示中は触らない。一時停止中だけ 音量 ±10%（0..100%、変えると足音で確認）・カメラ感度 ±0.5（0.5..8）・R でやり直し・Q で終了。`-pauseshot` は 2 秒後に開いて撮り、0.4 秒後に閉じる。
- **まだ無い**: DOM のオーバーレイ（PAUSE / MIO の表示）とキー入力の読み取り、`main.ts` への結線（いまの Space 一時停止との差し替え）。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 47 段目: 画面 HUD（MatchHud、2026-11-24）

`MatchHud.cs`（797 行）の**表示内容を決める部分**を `src/game/matchHud.ts` へ移した。テストは合計 **1109 件**（新規 27 件）。uGUI（Canvas / Image / Text の組み立てと配置）は DOM 側の仕事なので、ここは `HudSnapshot`（そのフレームの数値）→ `HudView`（文言・色・ゲージ・出す/隠す）の変換だけを持つ。

- **体力・状態**: 体力と敵の体力、予備動作中は「▲ 来るぞ」、倒れた（R で復帰を要求）/ GOD MODE / 怯み中。
- **ダウン・腹ダメージ**: 弱・強あと何発、腹パン・膝あと何発（残りをひるみ量・ダメージ量で割って切り上げ）、ダウン中・上限到達。
- **拘束の案内**: 掴み方（後ろ・押さえつけ・壁・ベアハッグ・足取り）、壁の各段階、膝蹴り／締め付けまでの残り、3 人・2 人がかり、猶予、時間切れ（足取りは「転ぶ」）、腹パン・顔パンの連撃とトドメ、投げまでの残り。危険色は 0.5 秒以下など。連撃中は帯を中央下（26）へ、馬乗りは 96、通常は 232。馬乗りは段階と引きずり起こしの進み。時間切れで解放された直後は 1.5 秒だけ出す。
- **波・ロック・手首**: 撃破／残り、次の一団までの秒、右へ進め、STAGE CLEAR のバナー（タイム・ベスト）。画面ロックの案内は右の端が近いほど明るく、0.35m 未満で点滅、クリア後は消える。手首ロックの残り回数と秒。
- **差分**: `FindFirstObjectByType` の探索と、同じ文字列を再代入しない最適化（Unity の Text 再レイアウト対策）は不要なので省いた。倒れて R が押されたときの全回復は `restoreRequested` で呼び出し側へ返す。
- **まだ無い**: DOM のオーバーレイ（ゲージ・帯・バナー）と `main.ts` への結線（いまの簡易 HUD との差し替え）。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 48 段目: 被弾の表情（PlayerFace、2026-11-24）

`PlayerFace.cs`（1186 行）を `src/game/playerFace.ts` へ移した。テストは合計 **1144 件**（新規 35 件）。VRM（Expression とブレンドシェイプ）への書き込みは `FaceSink`、彼女・拘束・アニメーター・馬乗りの状態は `PlayerFaceEnv`（`grapple()` / `anim()` / `mount()`）に注入する。ここは「どの重みをいつ書くか」だけを持つ。

- **被弾**: 段ごとの濃さ（小 0.66 / 中 0.88 / 大 1、腹は +0.10 と保持 +0.18 秒）を 0.05 秒で立ち上げ、怯みの硬直 + 0.12 秒のあと 0.35 秒で戻す。強い方を残す。顔 ⇔ 腹の配合は痛みと同じ速さで寄せる。殴られると反射で目を強く閉じる（通常 0.45 秒、拘束中 0.32 秒）。ダメージの直後 1.2 秒は、どの表情でも目を閉じたまま。
- **声**: 声の波形から 20ms ごとの音量の推移（`VoiceEnvelope.fromSamples`）を作り、声の始まり・終わり・2 つ目の山を求める。声が鳴ると口を母音（小=う / 大=あ / 腹=お、腹は 2 つ目の山から「う」）に置き換え、開きを音量に合わせる。声が出ている間は Angry / Sad を 0 にして口を譲る。通常の被弾は声の長さまで目を閉じ、拘束中は延ばさない。
- **まばたき・倒れている間**: 2.6〜5.2 秒おきのまばたき。ダウン中は濃さ 0.80 を保ち、進み 0.38 を超えたら目を閉じる。立ち上がりは 0.45 で、進み 0.55 を過ぎたら開ける。グロッキー〜抱え上げは目を閉じる。
- **拘束中**: 顔面パンチの被弾 / 腹パンの二段苦悶 / 汎用打撃 / 壁の二人目の「えっ？」/ グロッキー / パンチの合間の朦朧 / 予見の怯え / 足取り / 通常の拘束を、Unity と同じ優先順位と式で切り替える。困り眉のメッシュが無ければ Sad で代用する。
- **馬乗り**: 失神 / 被弾瞬間 / 跨られの恐怖見上げ（疲れで目がトロンとする）。
- **差分**: Unity 版にある `Subscribe` / `LinkStats` / `FindWorriedBrow` / `EyeCloseBlend` の探索はコンポーネント検索なので不要（`FaceSink` が持つ）。声の波形が 2 サンプルの代用データだけのときは、Unity 版と同じく声の冒頭（0.02 秒）以降の音量が 0 になる。
- **まだ無い**: `FaceSink` の VRM 実装（three-vrm の expressionManager と morph target への書き込み）と、`main.ts` への結線（いまの `faceWeights` ベースの簡易表情との差し替え）。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 49 段目: 表情の書き込み先（VrmFaceSink、2026-11-24）

`PlayerFace` の `FaceSink` を three-vrm で実装した（`src/game/vrmFaceSink.ts`）。テストは合計 **1149 件**（新規 5 件）。

- **Expression**（angry / sad / aa / ih / ou / oh / blink / surprised）は `expressionManager.setValue` へ 0..1 に丸めて書く。
- **直接のブレンドシェイプ**（Fcl_EYE_Angry / Fcl_BRW_Angry / Fcl_BRW_Sorrow）はメッシュの `morphTargetInfluences` へ。Unity の 0-100 を 100 で割る。`vrm.update()` で上書きされないよう、`flush()` を `vrm.update()` のあとに呼んで反映する。困り眉のメッシュが無ければ `hasWorriedBrow` は false（`PlayerFace` が Sad の表情で代用する）。
- **EnemyFigure について**: 先行する段（10〜14 段目）で Build / Primitives / Step / AttackPose / HoldPose / Finish と `enemyFigureRunner.ts`（`EnemyBrain` → 姿勢の結線）まで移し済み。この段では追加していない。
- **EnemyVrm は移植しない**: Unity 版は `StreamingAssets/enemy_v1.vrm` が**あれば**敵の見た目を VRM に差し替え、無ければプリミティブのまま動く。Unity のリポジトリにも `enemy_v1.vrm` は一度も入っておらず（`StreamingAssets` は `mio_v1.vrm` だけ）、Unity 版の敵も実際にはプリミティブのロボットである。したがって移植の対象外で、プリミティブのままが Unity 版と同じ（2026-11-25 訂正: 「素材の欠如で未」と扱っていたのは誤り）。素材が入ったら、骨の写し（`ProceduralRig` → VRM のヒューマノイド）を足す。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 50 段目: 世界の組み立て（GameSession、2026-11-24）

移植済みの各部を 1 つの世界に繋ぐ `src/game/gameSession.ts` を追加した。テストは合計 **1155 件**（新規 6 件、結合テスト）。Unity ではシーンの MonoBehaviour 同士の参照で繋がっていたものを、コンストラクタで組み立てる。描画（VRM・敵のプリミティブ・カメラ・DOM）は持たない。

- **組み立て**: `PlayerStats` / `PlayerMotor` / `PlayerGrapple` / `PlayerCombat` / `EnemyBrain` × N（名前 A, B, C…）/ `EnemyGroup` / `EncounterDirector` / `BeltScreenLock` / `MatchHud`。`update(dt, input)` が 1 フレーム進め、`hudView` に表示内容を返す。`position` / `yaw` を見た目へ写すのは呼び出し側（main.ts）。
- **結合テストで確かめたこと**: 開始で最初のアリーナをロックして 3 体が右端の外から入る / ロック中は歩ける幅（半幅 5m − 余白 0.5m）の外へ出られない / 何もしないと敵が寄って体力を削る / 殴り続けて（掴まれたらもがいて）3 体を倒すと撃破数が HUD に出て次の波が出る（`onDied` が `EncounterDirector` に届く）/ 倒れて R で全回復。
- **繋ぎ目で見つけたこと**: 拳の位置が無い間の代用（`attackOrigin`）は、床の高さだと判定の高さ（敵の根元 + 0.25〜1.60m）から外れて空振りし続ける。体の前 0.6m・高さ 1.2m にした。向きはモーター（`laneFacingSign`）が持つので、body の yaw へ毎フレーム写す（固定だと左の敵を殴れない）。敵は 5 秒ほどで掴み（Pin）に来るので、テストの彼女はもがく。
- **まだ無い**: `main.ts` からの利用（`GameSession` を作って毎フレーム `update`、VRM・敵の骨格・カメラ・DOM の HUD へ写す）。`ContactShadow`（足元の影、描画）と `VrmCharacterSlot`（VRM の読み込みと差し込み）の移植。HUD の `grapple` / `mount` / `bellyPunch` / `wrist` は `GameSession` ではまだ null を渡している（結線は各部の移植後）。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 51 段目: ブラウザで動かす（?game、2026-11-24）

`GameSession` を `src/gameMain.ts` から動かし、ブラウザで実際にプレイできるようにした（入口は `src/entry.ts`: `?game` ならゲーム、それ以外は従来の壁の場面 `main.ts`）。テストは合計 **1157 件**（新規 2 件）。Vite の開発サーバで `?game` を開き、画面で確かめた。

- **操作**: A / D または ← / → 移動、J 弱・K 強・L 崩し、掴まれたら J / K / L を連打、R で復帰、Esc で一時停止。`?title` でタイトル、`?gamelog` でログ。
- **描画**: 彼女 = VRM + `CharacterAnimator`（姿勢）+ `PlayerFace` / `VrmFaceSink`（表情）。敵 = `buildEnemyFigure` のプリミティブ骨格 + `EnemyFigureRunner`（姿勢）。カメラはベルト（X だけ追う、ロック中はゲート内）。HUD は DOM（体力・ダウン・腹・撃破数・画面ロック・拘束の案内・STAGE CLEAR）。タイトルとポーズは `TitleGate` / `PauseMenu` の状態を DOM に出す。
- **画面で確かめたこと**: 3 体が画面の右から入ってきて彼女を挟み、殴られて体力・ダウンゲージが減る / J で攻撃が出る / HUD が更新される（ゲームの時間は進んでいる）。
- **実機で見つけて直した不具合 3 件**（どれも単体テストでは見えなかった）:
  1. `EnemyFigureRunner` が敵の世界位置を `joints.root` に書いていたが、姿勢の関数（`applyPhasePose`）が毎フレーム `root.position` を 0 に戻すため、**敵が原点に立ったまま動かなかった**。C# の GameObject に当たる親（`holder`）を足し、位置と向きは `holder`、`joints.root` は倒れ角だけにした。回帰テストを追加。
  2. HUD の「弱あと◯発」が `AttackLibrary.light().flinch`（0 のまま）で割って **∞発**になっていた。`flinchValue`（種類ごとの既定値を返す）に直した。単体テストは同じ思い違いで通っていたので、0 でないことを確かめるテストを足した。
  3. 掴まれても HUD に拘束の案内が出なかった（`GameSession` が `grapple` に null を渡していた）。`PlayerGrapple` から写し、解放（Failed）の表示も結線した。結合テストを追加。
- **まだ無い**: 敵の大きさ（骨格 1.75m、見た目がずんぐり）と彼女の大きさの比の調整。壁拘束・ベアハッグ・腹パン連撃・馬乗りの `GameSession` への結線（HUD の `mount` / `bellyPunch` / `wrist` は null、`WallDirector` は未接続）、掴まれたときの彼女側の姿勢（`CharacterAnimator` に拘束役を渡す）、効果音（`WebAudioSfx` はユーザー操作後に `resume` が要る）、`ContactShadow`（足元の影。いまは太陽の影のみ）、`VrmCharacterSlot`（敵の VRM は Unity にも無い任意機能なので対象外、2026-11-25 訂正）。ヒットストップ・カメラ演出（`CombatFeel` / `CameraDirector` / `ThirdPersonCamera`）も `GameSession` にはまだ繋いでいない。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 52 段目: 手触りを ?game に繋ぐ（2026-11-24）

`?game`（`src/gameMain.ts`）に **CombatFeel / HitStop / CameraShake / HitFlash / WebAudioSfx** を結線した。テストは合計 1157 件のまま（描画側の結線なので新しい単体テストは無い。ブラウザで確かめた）。

- **ヒットストップ**: `CombatFeel` が当てた・殴られたで `HitStop.play` を呼び、`timeHost.timeScale` を 0 にして unscaled の時間で戻す。ポーズ中・タイトル中は戻さない。`PauseMenu` の「ヒットストップが残っていれば再開で時間を 1 にしない」も実際の `HitStop.isActive` につないだ。
- **カメラの揺れ**: `CameraShake.apply` を、カメラの基準位置を決めたあと・描画の直前に呼ぶ。
- **縁の赤**: 殴られると `HitFlash` の不透明度で、画面全体の放射グラデーション（DOM）を出す。
- **音**: ブラウザの自動再生ポリシーに合わせ、最初のキー入力で `createBrowserSfx()` を作って `resume()` する。振り・打撃・のけぞりが鳴る。被弾の声が鳴ると `PlayerFace.onHurtVoice` に渡して口を合わせる（声の録音素材は未読み込みなので、いまは声の音自体は鳴らない）。
- **ブラウザで確かめたこと**: コンソールにエラーなし。J を連打して音の再生回数が 振り 2 / 打撃 5 / のけぞり 5、`AudioContext` は `running`。掴まれると HUD に「拘束中（後ろから）連打で逃げる 0/10」が出る。
- **まだ無い**: `CameraDirector`（寄り引き）と `ThirdPersonCamera` の差し替え（いまは固定距離のベルトカメラ）。被弾の声の録音素材の読み込み。壁拘束・ベアハッグ・腹パン連撃・馬乗りの `GameSession` への結線、掴まれたときの彼女側の姿勢、`ContactShadow`、`VrmCharacterSlot`（敵の VRM は Unity にも無い任意機能なので対象外、2026-11-25 訂正）。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 53 段目: 敵の掴み姿勢（BackHoldPose / BearHugPose の結線、2026-11-24）

`EnemyFigureRunner.applyHoldPoses`（C# の LateUpdate 群）の空だった結線口に、**BackHoldPose**（背後からの掴み・羽交い締め・腹パン／顔パン・突き飛ばし・受け渡し）と **BearHugPose** の呼び出しを足した。`?game` では彼女の骨のワールド位置を `targetRig` として毎フレーム渡す。テストは合計 1157 件のまま。

- **見つけて直した不具合**: `GameSession` が毎フレーム `motor` の位置で `body` を上書きしていたため、`PlayerGrapple` の引き寄せ（ベアハッグで彼女を密着させる）が消えていた。掴まれている間は `body` の位置を `motor` へ書き戻すようにした（敵と彼女の間が 1.3m → 0.54m になった）。
- **ブラウザで確かめたこと**: コンソールにエラーなし。ベアハッグ中、敵の腕が彼女へ向かう。ただし**手首が目標の背中側まで届かない**。切り分け: `solveTwoBone` 単体では手首が目標の 0.03m 以内に着くが、直後の `settleElbowHinge`（肘をローカル X だけの蝶番に収める）で手首が 0.7m 戻される。`wrapArm` の pole が彼女の左右（敵から見て横）を向いているのに、敵の肘の蝶番は前後に曲がる軸なので、蝶番に収めると曲がる面が合わない。Unity と同じ式を逐語で写してあるはずなので、**Unity 側の `SolveTwoBone` / `SettleElbowHinge` と値を並べて比べる**必要がある（骨の向きの規約か、pole の取り方の差が疑わしい）。
- **まだ無い**: ベアハッグの腕が回りきらない件。PinHoldPose / OverheadHoldPose / WallAssistPose / AnkleHoldPose / HaulUpPose / WallKneeStrikePose の呼び出し（式は `rig/` にある）。壁拘束・腹パン連撃・馬乗りの `GameSession` への結線。掴まれたときの彼女側の姿勢の細部。`CameraDirector` / `ThirdPersonCamera`。被弾の声の素材。`ContactShadow` / `VrmCharacterSlot`。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 54 段目: 肘の蝶番の不具合（settleElbowHinge、2026-11-24）

53 段目で未解決だった「ベアハッグで敵の手首が目標に届かない」の原因を特定して直した。テストは合計 **1161 件**（新規 4 件）。

- **原因**: `settleElbowHinge`（`holdPoseIk.ts`）が上腕を軸 a まわりに回すのに three.js の `rotateOnWorldAxis` を使っていたが、これは **親が回っていない前提**（three.js の仕様）。C# は `upper.rotation = AngleAxis(roll, a) * upper.rotation` でワールドの回転なので、親（敵の向き `holder` の yaw -90° など）が回っていると別の軸まわりに回り、肘と手首が動いてしまっていた。以前のテストは親が回っていない骨格でしか試していなかった。
- **直し方**: ワールドの回転 `worldRoll` を、親のワールド回転で局所へ直して掛ける（`parentQ⁻¹ · worldRoll · parentQ · q`）。
- **回帰テスト**: 親の向きを 0 / -90° / 63° / 180° にして、横向きの pole で解いたあと、収める前後で手首が 1cm 以上動かないこと。直す前の実装に戻すと 3 件が落ちる（確認済み）。
- **ブラウザで確かめたこと**: `?game` で背後から掴まれると、敵の両手首が彼女の背骨から 0.30m の所（腰の両脇）にあり、羽交い締めの形になる。ベアハッグ（正面）は、この回では掴みの種類が背後になったため画面では見ていない（単体では上の回帰テストで確認）。
- **まだ無い**: PinHoldPose / OverheadHoldPose / WallAssistPose / AnkleHoldPose / HaulUpPose / WallKneeStrikePose の呼び出し。壁拘束・腹パン連撃・馬乗りの `GameSession` への結線。`CameraDirector` / `ThirdPersonCamera`。被弾の声の素材。`ContactShadow` / `VrmCharacterSlot`。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 55 段目: 押さえつけの姿勢（PinHoldPose の結線、2026-11-24）

`EnemyFigureRunner.applyHoldPoses` に **PinHoldPose**（レーンの押さえつけ）を足した。テストは合計 **1162 件**（新規 1 件）。

- **呼び出し**: 膝の予備動作（`kneePulse > 0`）で、彼女の腹の表面（`pinBellyPoint`）へ膝を合わせ（`alignPinKnee`）、同じフレームに胸と顎を引く（`braceHoldUpperBody(33·kick, 0, 20·kick)`）。壁以外では、両手で彼女の前腕を掴む（右手は彼女の左腕、左手は右腕。`solvePinHold`）。もがかれるほど肩が浮く分（`0.12 · progress`）手を上げる。
- **見つけて直した不具合**: `alignPinKnee`（`pinHoldPose.ts`）が、C# では**ワールド**の値（`_hips.position += moved`、`hip.rotation = Slerp(...)`）を、three.js の**局所**の `position` / `quaternion` へそのまま足していた。親（敵の向き `holder`）が回っていると別の方向へ動く。54 段目の `settleElbowHinge` と同じ種類の不具合で、親が回っていない骨格でしかテストしていなかったのが原因。ワールド → 局所へ直す `shiftWorld` / `slerpWorld` を足し、骨盤・股関節・膝・足首・軸足の 6 か所を差し替えた。回帰テスト: 親の向きを 0 / -90° / 63° / 180° にして、膝と腹の距離・敵の局所での膝の位置が同じこと。
- **ブラウザで確かめたこと**: 押さえつけ中、敵の手首が彼女の**反対側の前腕**から 0.16m の所にあり（交差する持ち方で Unity と同じ）、膝を出すと膝頭が腹の表面から 0.15m（`surface = 0.085 + 1.75·0.039 = 0.153`）に着く。直す前は 0.7m 離れていた。コンソールにエラーなし。
- **次に疑うべきこと**: 同じ「ワールド値を局所へ書く」パターンが、ほかの `rig/` の姿勢関数（`wallHoldPoses` / `haulUpPose` / `mountPose` / `holdPoseIk` の足の IK）にも残っていないか。親が回った状態でのテストを足しながら確かめる。
- **まだ無い**: OverheadHoldPose / WallAssistPose / AnkleHoldPose / HaulUpPose / WallKneeStrikePose の呼び出し。壁拘束・腹パン連撃・馬乗りの `GameSession` への結線。`CameraDirector` / `ThirdPersonCamera`。被弾の声の素材。`ContactShadow` / `VrmCharacterSlot`。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。
- **追記（時間切れで落ちることがあった件）**: この段の途中の全件実行で、重いテスト（`gameSession.test.ts`・`characterAnimator.test.ts` など）が 5 秒の既定を超えて落ちた。原因は、前に打ち切った `vitest` のプロセスが 2 つ残って CPU を使い続けていたこと（全件 65 秒 → 止めると 3 秒前後）。残りの `vitest` を止めると解消した。重い結合テストには `vi.setConfig({ testTimeout: 60000 })` を入れてある。全件を回す前に、残りの `vitest` / `vite` が無いかを確かめること。

### ゲーム側 56 段目: world → local の取り違えの総点検（2026-11-24）

54 段目（`settleElbowHinge`）と 55 段目（`alignPinKnee`）で見つけた「C# ではワールドの値を、three.js の局所の `position` / `quaternion` へそのまま書いていた」不具合を、`rig/` の姿勢関数すべてで洗った。テストは合計 **1165 件**（新規 3 件）。

- **点検の方法**: `position.add/set/copy`・`quaternion.slerp/copy/premultiply/set`・`rotateOnWorldAxis`・`getWorldQuaternion`・`setFromUnitVectors`・`setFromRotationMatrix` を grep し、値がワールドか局所かを 1 か所ずつ確かめた。親が回っていない骨格ではどれも正しく見えるので、**親（敵の向き `holder`）を回したときに、敵の局所で同じ形になること**を回帰テストにした。
- **見つけて直した 3 件**（どれも直す前に落ちることを確認）:
  1. `solveWallKneeStrike`（膝蹴り）: ワールドの回転差を `hip.quaternion.premultiply` で局所へ掛けていた。`applyWorldRotation`（親の回転で共役にして掛ける）に替えた。
  2. `aimMountArm`（馬乗りの腕）: ワールドの回転を `shoulder.quaternion` へ代入していた。`setWorldRotation`（親の回転を打ち消して代入）に替えた。
  3. **`solveLegIK`（足 IK、歩き・立ちの全ての敵の脚）**: 膝の向きをワールドで解いたまま局所へ入れていたので、**敵が向きを変えると脚が向きぶん振り回されていた**（向き -90° で足首が腰の横へ 0.18m ずれる）。回した分を戻してから入れる。向き 0 では従来と同じ。
- **問題なしと確かめたもの**: `backHoldPose` の `slerp`（保存済みの局所の回転どうし）、`haulUpPose` の `slerp`（解いた局所どうし）、`mountPose` の腰（親の回転で既に共役）、`wallHoldPoses` の `aimArm`（局所どうし）、`enemyFigurePose` / `HoldPose`（局所のオイラー角）。
- **ブラウザで確かめたこと**: `?game` で敵が歩く脚が、片足を前・片足を後ろへ曲げた歩きの形になる。コンソールにエラーなし。
- **足してある道具**: `holdPoseIk.ts` に `applyWorldRotation` / `setWorldRotation`、`pinHoldPose.ts` に `shiftWorld` / `slerpWorld`。以降の姿勢の移植では、ワールドの値を書くときはこれらを使う。
- **まだ無い**: OverheadHoldPose / WallAssistPose / AnkleHoldPose / HaulUpPose / WallKneeStrikePose の呼び出し。壁拘束・腹パン連撃・馬乗りの `GameSession` への結線。`CameraDirector` / `ThirdPersonCamera`。被弾の声の素材。`ContactShadow` / `VrmCharacterSlot`。
- **確認**: `npx tsc --noEmit` / `npx vitest run`（1165 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 57 段目: 壁を WallDirector へ差し替え（?walladapter、2026-11-24）

`src/game/wallDirectorAdapter.ts` を全面改修し、`main.ts` に `?walladapter` を追加した。既定は従来の `WallSequence` のままで、オプションを付けたときだけ移植版の `WallDirector` で壁の場面が動く。

- **互換 API**: WallSequence が持つ 57 箇所の読み取り口を全部揃えた（`captor` / `assist`（実 `EnemyBrain` も可）、`motor.isAirborne`、`stats` / `session` / `player`、`heldBelly`、`punchesDone`、`phase`（`pause` を含む 5 値）、`downAge`、`tossSide`、`strikeOf`、`onHit`（WallHit 互換）、`onStage` / `onToss`、`forcedTossForward`、`autoGetUp`、`random`、`start` / `update`）。コンストラクタで body.position と motor.position を startPosition に置くようにして、`start()` 前に位置を読んでもズレないようにした。
- **EnemyBrain の結線**: `?walladapter` では EnemyBrain × 3 を WallDirector の敵として生成し、`EnemyFigureRunner` に targetRig（ProceduralRig のワールド骨）を渡した。膝の完了を `WallDirector.onWallKneesFinished` へ橋渡しし、`stats.grapple` / `stats.onLaunch` も WallSequence と同じ形で結線した。
- **確認した範囲**: 統合テストで 壁の段階 → 膝 → 二人がかり 6 発 → 三人がかり → 投げ捨て → ダウン → 起き上がり まで約 20.7 秒で進み、`onHit` 7 発以上・`onToss` 1 回を確認。既存の `wallParity.test.ts` も壊していない。新規 10 件（アダプタ 8・起動フラグ 1・統合 1）。
- **まだ見ていない**: `?animpose`（手書き版）との画の並べ比較。既定の切り替えと、手書きの `poseBody` / `applyLying` / `solveOverheadArms` の削除は並べ比較のあと。

### ゲーム側 58 段目: 三人称カメラと接地影の結線（2026-11-24）

`ThirdPersonCamera`（42 段目）と `CameraDirector`（41 段目）を `GameSession` へ組み込み、`?game` の固定距離ベルトカメラを置き換えた。あわせて `ContactShadow.cs` を `src/game/feel/contactShadow.ts` へ移し、VRM の骨位置から足元の影を描くようにした。

- **カメラの結線**: `GameSession` が `cameraRig`（ThirdPersonCamera）と `cameraDirector` を持ち、`update()` のあとに `LateUpdate` 相当で構図を決める。`CameraWorld` は `isDown` / `grappleKind` / `hipsPosition` を session 状態から埋め、`project` / `fov` / `sphereCast` は `GameSessionOptions` から注入する。`CameraDirector` は `PlayerStats.hitReceived` / `staggered` と `PlayerCombat.hitLanded` を購読して `pushDistance` / `pushPivot` を押し込む。
- **three.js への写し**: `gameMain.ts` は Unity 空間の出力を「位置は x 反転、回転は (x, −y, −z, w)」で three.js カメラへ写す（`UTransform` と同じ規則）。マウスホイールを `scroll` として渡し、距離変更が効く。光源もカメラに追従させる。
- **接地影**: `ContactShadow.cs` の寸法計算（低い骨だけから中心・半径を求め、0.10 秒で追従）を移植。径向グラデーションの `CanvasTexture` を貼った Plane を足元に置き、Unity 空間の中心 x を反転して描画する。テスト 4 件追加（立ち・倒れ・追従・rig なし）。
- **修正したテスト**: `gameSession.test.ts` の壁位置アサーションが Unity の実挙動（Slam 直後は wallContactDepth 0.10 手前）と食い違っていたので、Unity の `WallPinRuntimeTests` と同じ「壁側へ押し出され、壁を突き抜けない」範囲に直した。
- **確認**: `npx tsc --noEmit` / `npx vitest run` / `npx vite build` すべて通過。ブラウザの実機確認は DSH Browser Control 拡張が未接続のため未実施。

### ゲーム側 59 段目: 馬乗り・引き起こしの結線（2026-11-24）

`GroundMountAttack.cs`（34 段目で状態と姿勢値のみ移植）と `GroundHaulUp.cs`（35 段目）の状態遷移を、`src/game/feel/groundMountController.ts` / `groundHaulController.ts` として実装し、`GameSession` に結線した。

- **馬乗り**: 倒れて 0.75 秒後に 3m 以内の敵を探し、Approach(1.2m / moveSpeed) → Mount 0.68 →（うつ伏せなら Roll 1.00）→ Windup 0.53 → Strike 0.14 → Recover 0.33 → 5 発目のあと Dismount 0.42。もがき 6 回で脱出し、Dismount で敵をよろめかせて彼女を起き上がらせる。Strike のあと拳が頭から 0.20m 以内なら `PlayerStats.receiveHit` で顔にダメージ。
- **引き起こし**: 2.2m 以内の敵が Chance 0.35 で選ぶ（`?haultest` 相当の強制も可）。Approach → Grab 0.70 → Haul 2.20（0.58 で 2 回目の「ぐいっ」）→ Release 0.50 → Settle 0.40。もがき 6 回で振りほどく。Grab 以降は彼女が自分で起き上がれない。
- **起き上がりの口の統合**: 両コントローラが `PlayerStats.groundMount` を触るので、`GameSession` が最終的な `blocksGetUp` / `resetKnockdown` を設定して二者を合成した（Unity の `MountBlocksGetUp || Haul.BlocksGetUp` と同じ）。
- **結線**: `GameSession` が `mount` / `haul` を持ち、`update()` で倒れている間だけ進行させる。`onRigReady`（VRM のリグ）と拳の距離は `gameMain.ts` から渡す。拳の距離は今は敵の位置と彼女の頭の距離の近似で、骨が取れるようになったら差し替える。
- **テスト**: 新規 5 件（探索開始・起き上がりブロック・6 回で脱出・5 発で Dismount・うつ伏せで Roll）。Unity と同じく 5 発目の Recover では punches をインクリメントしない点も固定した。
- **まだ無い**: カメラ候補の全探索（FaceVisibility 依存、約 600 行）、音・顔演出、`HaulUpPose` / `MountPose` への TargetRig の結線、画での確認。

### ゲーム側 60 段目: 腹パンのトドメ・声・VRM スロット（2026-11-24）

- **腹パン連撃のトドメ**: `HeldBellyPunchDirector` に C# の `Phase.Finisher` / `FinisherDodge` / `Collapse` を実装した。5 発コンボのあと `GrappleHandOff.decideAfterCombo → tryChain` が失敗すると Finisher へ入り、`FinisherHoistSeconds 0.55` の抱え上げ → トドメの発注 → 命中で `CollapseHoldSeconds 0.46` の崩れを保持してからダウン。顔トドメは `EvadeLeadSeconds 0.42` のリードで拘束役を退かせ、`FinisherBuckle` で崩れかからせる。トドメ役が 4 回見つからなければ保険の解放ダウンへ落とす。`GameSession` に結線し、`PlayerStats.hitReceived` から命中を渡す。新規 4 件。
- **被弾の声**: Unity の `Resources/Voice/{hurt_small,hurt_large,hurt_belly}.wav` を `public/voice/` へコピーし、`?game` は最初のキー入力で `fetch` → `decodeAudioData` → `WebAudioSfx.loadVoice` する。鳴った瞬間は `hurtVoicePlayed` → `PlayerFace.onHurtVoice` に流れ、口の母音が声に合わせて動く。
- **`VrmCharacterSlot`**: `src/game/vrmCharacterSlot.ts` に移植した（ファイル名・向き補正・スケール・`loaded`・`applySettings`・`dispose`）。`gameMain.ts` の直接 `GLTFLoader` を置き換え、ファイルが無ければ例外を投げずカプセル側で続く。新規 4 件。
- **残り**: `?animpose` と `?walladapter` の画の並べ比較。

### ゲーム側 61 段目: 馬乗りのカメラの選び方（GroundMountAttack のカメラ、2026-11-24）

`GroundMountAttack.cs` のカメラ部分（`FrameMount` / `FrameProneRoll` / `ScoreMountShot` / `ZoomOnFace` / `BackOffFromLens` / 候補の探索）を `src/game/feel/mountCamera.ts` へ移した。59 段目の「まだ無い」にあった「カメラ候補の全探索（FaceVisibility 依存）」にあたる。値は Unity 版の最新（2026-11-23）に合わせた。

- **候補**: 彼女の体の脇から、水平 1.35 / 1.55 / 1.75 / 1.95m × 高さ 0.9〜2.1m × 頭の方へ ±30°（左右 2 側）。見下ろし 60° を超えるものは弾く。最初の 1 回（跨った瞬間）だけまとめて測り、以降は毎フレーム 12 個ずつ・0.2 秒おきに探索する。
- **採点**（`scoreMountShot`）: レンズと敵が 0.62m 未満・覆いかぶさった敵（顔の上 0.35〜1.2m のカプセル）がレンズと顔の間に入る・顔が画面の高さの 4% 未満・顔が読めない（向き 60° 超）は不採用。残りは 顔の可視率 + 顔の大きさ（最大 +0.2）+ 顔の正面に近いほど（最大 +0.4）− 遠いほど（最大 −0.35）− レンズが 0.95m 未満（最大 −0.3）− 反対側へ回る（−0.25）。使える画が無いときの退避先は、レンズ下限を割らず・顔が読める・レンズに余裕がある順。
- **固定と選び直し**: 跨った瞬間に画へ cut し、顔が画面の高さの 16% になるまで画角を絞る（下限 20°）。固定中は動かさず、腕などがレンズの前に来たときだけ最大 0.35m ずらして避ける（余裕 0.5 + 0.25m、追従 40/s）。顔が隠れ続けて 0.4 秒・背けたまま 0.6 秒・レンズが下限の少し手前まで埋まったときは、その時点の姿勢で選び直す。仰向けに返される Roll は、腰の脇から斜めに見下ろす固定の画。
- **結線**: `GameSession.attachMountCamera({ head, hips, figures })` で有効にし、馬乗り中に `cameraRig.update` の前へ要求する。`gameMain.ts` は彼女の頭の骨（位置・向き）と、敵の骨格のプリミティブ（球・カプセル・箱）を遮蔽判定の形へ写して渡す。
- **見つけて直した不具合**: 59 段目の `GroundMountController.end()` に、Unity の `End()` が持つ**再マウントの待ち（RemountDelay 2.5 秒）と `HoldFire(0.8)`** が無かった。結合テストで馬乗りの段階を追うと、離れた敵が 0.02 秒後にまた跨っていた。待ちを足し、回帰テストを入れた。
- **テスト**: 新規 20 件（補間・順位・覆いかぶさり・測定用カメラ・探索と採点・固定と避け・選び直し・段階の使い分け・`GameSession` との結合）。
- **まだ見ていない**: 画（ブラウザの静止コマ）での顔の映り方。Unity 版の `Verify/preview` の sheet.png との見比べ。

### ゲーム側 62 段目: 馬乗りと引き起こしの腕（TargetRig の結線、2026-11-24）

`EnemyFigureRunner.applyHoldPoses` の先頭に、**馬乗り**（`EnemyFigure.Mount.cs` の `ApplyGroundMount`）と**引き起こし**（`HaulUpPose`）を結線した。

- **馬乗り**: 状態機械（`GroundMountController`）の段階・進み・溜め・打ち込み・もがき・脱出を `MountInput` に組み、跨っている敵だけに `applyGroundMount` を当てる（Approach は何もしない）。`mountPose.ts` の段階に Windup（振りかぶり）を足した。ロールで持ち上げる肩は、体の向きの脇（BodyAxis × side）に近い側で決める（C# の `RollLeftShoulder`）。
- **引き起こし**: `GroundHaulController` の grip / lift で `solveHaulUp`（両腕を彼女の脇の下へ差し込み、胸の向こう側へ回して抱える）。
- **TargetRig**: `gameMain.ts` は彼女の骨のワールド位置を毎フレーム `targetRig` で渡し、`groundMount` / `groundHaul` を env に載せる。
- **テスト**: 新規 3 件（跨りの打ち込みで拳が頭へ届く・当事者でない敵には当てない・引き起こしで両腕が肩へ入る）。
- **まだ無い**: 馬乗りの拳の当たりは、まだ敵の位置と頭の距離の近似（59 段目から変わらず）。骨が取れるので `wristL` / `wristR` の位置へ差し替える。
- **確認**: `npx tsc --noEmit`（エラーなし）/ `npx vitest run`（78 ファイル・1217 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 63 段目: 画で確かめて見つけた不具合と、壁のカメラ・馬乗りの移動（2026-11-24）

ブラウザ（Vite の開発サーバ、`?game`）で、壁拘束を最後まで・馬乗りを動かして撮り、画と数値（`FaceVisibility` の可視率）で確かめた。**画で確かめるまで見えなかった不具合が 6 件あった**（単体テストは全部通っていた）。

- **画で見つけて直した不具合**
  1. **敵が 2 倍太かった**: `enemyFigure.ts` のカプセルが `CapsuleGeometry(1, 1)`（半径 1）だったが、Unity のカプセルのプリミティブは**半径 0.5・高さ 2**。幅が 2 倍・縦も 1.5 倍に歪み、画面を埋めて彼女を隠していた。`CapsuleGeometry(0.5, 1)` に直した。回帰テスト: 胴の幅・高さ・奥行きが `2 × radiusX` / `length` / `2 × radiusZ`。
  2. **カメラの向きの写し方が間違っていた**: `gameMain.ts` が Unity 空間のカメラを、位置は x 反転・向きは四元数 (x, −y, −z, w) で写していたが、シーンの物体はゲームの座標をそのまま置いている（x を反転していない）。カメラが物体と逆側に居て、床しか映らなかった。位置はそのまま、向きは「前」「上」を取り出して `lookAt` に直した（描画は CSS で左右反転して +X を右へ戻してある）。`projectUnity` も見た目の x に合わせた。
  3. **壁拘束が最後まで進まなかった**: `GameSession` が、敵が膝を打ち切ったことを `WallDirector` に伝えていなかった（`?walladapter` のアダプタにだけあった結線）。膝待ちの 30 秒タイムアウトまで二人目が呼ばれず、二人がかりの前に拘束が切れていた。結線して、膝 5 発 → 二人目 → 二人がかり → 三人がかり → 投げ捨てが約 30 秒で通る。結合テストを追加。
  4. **馬乗りの敵が跨る位置へ動かなかった**: 馬乗りの状態機械に、敵の**移動**（歩き寄り・腰の手前で止まる・跨る位置へ寄る・跨っている間の追従・足側へ離れる・ロール明けの跨り直し）が無く、通常の AI（追跡・横回り）が敵を上書きしていた。`GroundMountAttack.cs` の `SetApproachSpot` / `WalkToMountSpot` / `MoveTowardsPose` / `StayOnMountSpot` / `TickResettle` と跨る側（`_side`）を移し、`GameSession` の world に `groundMountOwns`（跨っている敵と引き起こし中の全員は通常 AI を止める）を足した。画で、敵が彼女の腰から 0.16m に跨る。テスト 6 件。
  5. **馬乗りの腰・頭が体の位置の近似だった**: 馬乗りと引き起こしが使う彼女の腰・頭が `body.position + 0.2`（同じ点）だった。`GameSession.rigBones` で骨のワールド位置を渡すようにした。拳の当たり判定も、敵の拳の骨と彼女の頭の距離に差し替えた（以前は敵の位置との距離の近似）。
  6. **馬乗り・壁のカメラが使う頭・腰・敵の体の空間**: 骨を `UTransform.position`（Unity の鏡像、x 反転）で読んでいたため、ゲームの座標（x 反転なし）とずれていた。シーンのワールド位置で読む。敵の体の遮蔽用の形も同じ空間で組み直した。
- **壁押さえつけのカメラ**（`PinHoldPose.cs` の壁の枝）を `src/game/feel/wallPinCamera.ts` へ移した: 壁へ押し出される間・投げ捨ては彼女と壁の間の斜め上から、押さえつけ（膝・猶予）は `WallHeldShot` / `WallKneeShot`（背の低い拘束役は彼女の側へ寄る）、二人・三人がかりは `WallSplitCamera` の正面の画（入った 1 回だけ cut、頭が枠から出たら注視点をずらす）。`GameSession` が壁の拘束中に要求する。
- **画での確認（静止コマ、`window.__game.faceReading()` の `FaceVisibility`）**:

| 場面 | 顔の可視率 | 顔の向き | 読めるか | 下限（`RequiredRatio`） |
|---|---|---|---|---|
| 壁 押さえつけ（膝が入る） | 0.80 | 48° | 読める | 0.75 |
| 壁 二人がかり（Y 字） | 0.80 | 10° | 読める | 0.75 |
| 壁 三人がかり | 0.80 | 11° | 読める | 0.75 |
| 馬乗り（振りかぶり〜打ち込み） | 1.00 | 58° | 読める | — |

  どれも彼女の顔が画面に映り、壁が背景にある（二人がかり・三人がかりは Unity の `wallsplit` と同じ、顔を中心に左右から敵が殴る構図）。Unity 版の `Verify/preview/wallsplit-*` の sheet.png との**並べた見比べは、まだしていない**（スパイク側の撮影だけ）。
- **まだ見ていない・まだ違う**:
  - 馬乗りの打撃の当たりは、表示のコマ（このページの描画は約 5fps に落ちる）が荒いと、打ち込みの終わりの 1 コマ前の拳の位置を読むため当たらないことがある（描画のあとに次の `update` が拘束を読む順序は 60fps なら 1/60 秒のずれ）。60fps での当たりの確認は未。
  - うつ伏せで倒れたときの画（ロール）、引き起こし（`haul`）、ベルトの三人称カメラの静止コマは未確認。
  - 馬乗りのカメラの候補は、全て不採用で退避先（`mountFallback`）を使った（可視率 1.00・顔の向き 58° で読める画）。通常の採用の画になる条件は未確認。
  - `PinHoldPose` のレーンの押さえつけのカメラ（`HoldFocus`）、`OverheadHoldPose` / `WallAssistPose` の呼び出しは未。（**2026-11-26 訂正**: `OverheadHoldPose` / `WallAssistPose` は結線済み: `src/game/enemyFigureRunner.ts:349`（`solveOverheadHold`）・`:356`（`solveWallAssist`）を、壁拘束の間は毎フレーム呼ぶ（runner は `gameMain.ts` の frame から `f.runner.update`）。）
- **確認**: `npx tsc --noEmit`（エラーなし）/ `npx vitest run`（78 ファイル・1225 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 64 段目: 引き起こし・ロール・三人称カメラを画で確かめる（2026-11-24）

63 段目に続き、ブラウザ（`?game`）で引き起こしとうつ伏せのロールとベルトの三人称カメラを撮って確かめた。**ここでも、画で確かめるまで見えなかった不足が 3 件あった**。

- **画で見つけて直した不足**
  1. **引き起こしの敵が動かなかった**: `GroundHaulController` に敵の移動が無く、離れた敵がその場で立ったまま段階だけ進んでいた。`GroundHaulUp.cs` の `Spot` / `TickApproach` / `Follow` / 抱え直し（`hugSpot`）/ `TickSettle` を移した: 歩き寄りは頭の向こう側（頭 + 軸 × 0.40m）へ、歩く間は進む方向を向き着く手前の 3 割で彼女の方へ向き直る。Haul では embrace の重みで抱え直しの位置（仰向けは背後 0.5m、うつ伏せは腰から頭の向きへ 0.5m）へ寄り、Settle で拘束の位置（仰向けは背後 `BackGrabStandoff` 0.34m）へ回って終わる。テスト 5 件。
  2. **彼女の引き起こし・馬乗りの姿勢が駆動されていなかった**: `gameMain.ts` が `CharacterAnimator` に `haul` / `mount` のビューを渡しておらず、彼女は倒れたまま（`PoseHauled` も、ロール `MountRoll` も、打撃の反動も動かない）だった。`GroundHaulController.view()` と、馬乗りの状態から組んだ `MountView`（反動・怯え・溜め・打ち込み・ロールの肩・転がる向き 等）を渡した。
  3. **引き起こしのカメラが無かった**: `GroundHaulUp.RequestShot` を移した。敵と反対の斜め前（彼女の足の先の側）から、仰向けは顔を見下ろし、立つほど正面・目の高さへ回る。うつ伏せは反対の脇から約 2.6m・低めに。掴む瞬間は 12% 遠くから寄る。歩き寄りの間は撮らず、最初の 1 回だけ cut。テスト 4 件。
- **画での確認（静止コマ、`window.__game.faceReading()` の可視率）**:

| 場面 | 顔の可視率 | 顔の向き | 読めるか |
|---|---|---|---|
| 引き起こし（Haul、持ち上がり 0.82） | 1.00 | 13° | 読める |
| うつ伏せのロール（進み 0.91、仰向けへ返った） | 1.00 | 54° | 読める |
| ベルト（立って敵と向き合う） | 1.00 | 135° | 横顔（ベルトは側面から見るので読めなくてよい） |

  引き起こしは、敵が彼女の頭の向こうで抱え、彼女が上体を起こされる。ロールは、うつ伏せの彼女が仰向けへ返り、敵が腰に跨る。ベルトのカメラは彼女を横から映し、敵と向き合う。どれも描画は壊れていない（コンソールのエラーは、404 の資源が 1 件: 声の素材の読み込み）。
- **まだ見ていない・まだ違う**:
  - **Unity 版の `Verify/preview` の sheet.png（`wallsplit-*` / `bellybody-*` / `haul-*`）との並べた見比べ**は、全場面でまだ。ここまでの確認は、スパイク側の静止コマと可視率の数値だけ。
  - 引き起こしの `KeepHeadsApart`（敵の頭・胸が彼女の頭に埋まらないよう押し下げる）、`GrabHand` / `PullAnchor`（髪を掴む手・手首を引く先）は未（敵の腕が彼女の脇の下へ入る `HaulUpPose` は結線済み）。（**2026-11-26 訂正**: `KeepHeadsApart` は実装・結線済み: `src/game/feel/groundHaulController.ts:174`、呼び出し `:307`（下の 1318 行）。`GrabHand` / `PullAnchor` は移さないと決定（下の「GrabHand / PullAnchor / EnemyShoulder」の行。`groundHaul.ts:150` の `pullAnchorOffset` は未使用）。）
  - 馬乗りの打撃の当たりを 60fps で確かめていない（このページの描画は約 5fps に落ちる）。
  - 声の素材の 404（`public/voice/`）の原因は未調査。
- **確認**: `npx tsc --noEmit`（エラーなし）/ `npx vitest run`（79 ファイル・1234 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 65 段目: Unity の sheet.png と見比べて見つけた差、404、間合い、呼吸（2026-11-24）

Unity 版の `Verify/preview/wallsplit-20261123-144832/sheet.png`（壁拘束の全体、約 18 秒・360 コマ）を読み、同じ場面のスパイクの静止コマと見比べた。

- **見比べて見つけた差（直した）**: Unity の二人がかり（Y 字）は、**彼女の両腕が真横へ広がり**（両手首を敵が掴む）、顔が画面中央、敵が左右から腹を殴る。スパイクは彼女の腕が体の脇に下りたままだった。原因: `CharacterAnimator` に渡す拘束の見た目（`GrappleView`）が、`PlayerGrapple` 自身には無い壁の重み（手首を掴まれて頭上へ・二人がかりで両腕を広げる・三人がかり・投げ捨て・壁の手首固定）を持っておらず、姿勢が駆動されていなかった。`GrappleSession`（段階と重み）と `WallDirector`（顔の向き・投げ捨ての向き・二人目の登場）から束ねる `grappleView` を `gameMain.ts` に足した（`wallRestraintWeight` は壁の間 `wallGripWeight`、離れたら 0.25 秒で抜ける。`wallAdhereWeight` は Held で 0.40 秒で 1 へ）。直したあとの静止コマは、Unity の Y 字と同じく彼女の両腕が真横へ広がり、顔が中央で読める（可視率 1.00・顔の向き 16°）。
- **見比べて、同じだったところ**: 壁の押し出し・膝・Y 字・三人がかりの構図（彼女を中心に左右から敵が殴る、背景に壁）。顔の可視率は 0.80〜1.00 で、Unity が測った 0.83〜0.96（`RequiredRatio` の根拠）と同じ範囲。
- **見比べて、違うままのところ**: Unity は背景にビルの壁・空・影の付いた地面があるが、スパイクは無地の壁と床。Unity は画面左上にデバッグ表示がある（スパイクは HUD が別）。引き起こし（`haul-*`）・腹パン（`bellybody-*`）の sheet.png とは**まだ見比べていない**。
- **404 の原因**: 声の素材ではなく `/favicon.ico`（ブラウザが既定で要求する）だった。`index.html` に空の `<link rel="icon" href="data:,">` を入れて消した。声（`hurt_small` / `hurt_large` / `hurt_belly`）は最初のキー入力で 3 本とも読み込まれる（`hasClip` で確認）。
- **引き起こしの間合い（`KeepHeadsApart`）**: 抱え直し（Haul）の間、敵の頭・胸が彼女の頭に `MinHeadGap` 0.32m / `MinChestGap` 0.34m まで近づいたら、敵を水平に押し下げる。押し下げは敵の真後ろへ、上限は仰向け 0.45m・うつ伏せ 0.22m（腕が伸び切らないため）。離れたら 1.5/s で戻す。`GameSession.enemyChest` で敵の胸を渡す。テスト 4 件。
- **呼吸（`IdlePose`）**: 胸の局所回転へ `sin(time × 1.15) × 0.9°` の X 軸回転を、姿勢のあとに毎フレーム掛ける（`src/rig/idlePose.ts`）。テスト 3 件。腕下ろしは `PoseIdle` が作る。
- **まだ**: 引き起こしの髪を掴む手・手首を引く先（`GrabHand` / `PullAnchor`）、`OverheadHoldPose` / `WallAssistPose` の呼び出し（壁の二体目の腕は、画ではつかんでいるように見えるが、呼び出しの実装は `rig/` の式を使う形のまま）、レーンの押さえつけのカメラ、馬乗りの打撃の 60fps での確認、（敵の VRM は Unity にも無い任意機能なので対象外、2026-11-25 訂正）。（**2026-11-26 訂正**: `GrabHand` / `PullAnchor` は移さないと決定（下の「GrabHand / PullAnchor / EnemyShoulder」の行。`groundHaul.ts:150` の `pullAnchorOffset` は未使用）。`OverheadHoldPose` / `WallAssistPose` は結線済み: `src/game/enemyFigureRunner.ts:349`（`solveOverheadHold`）・`:356`（`solveWallAssist`）を、壁拘束の間は毎フレーム呼ぶ（runner は `gameMain.ts` の frame から `f.runner.update`）。）
- **確認**: `npx tsc --noEmit`（エラーなし）/ `npx vitest run`（80 ファイル・1241 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 66 段目: 引き起こしの sheet.png と見比べて、敵の体の使い方（BuildHaulPose）を移す（2026-11-24）

Unity 版の `Verify/preview/haulprone-20261122-220539/sheet.png`（うつ伏せの引き起こし、約 5 秒・96 コマ）を読み、スパイクの静止コマと見比べた。

- **見比べて見つけた差（直した）**: Unity は、起こしている敵が**膝を落としてかがみ**（彼女の上体の脇で片膝をついて）、立ちながら後ろへ反って引き上げる。スパイクは敵が**棒立ち**のまま腕だけ伸ばしていた。`EnemyFigure.Step.cs` の `BuildHaulPose`（Crouch / Lean / EmbraceWeight から腰・脚・上体を作る）が未移植だった。`buildHaulPose`（`enemyFigureHoldPose.ts`）に移し、`EnemyFigureRunner` が、起こしている敵（`Grab` 以降）の姿勢に重ねる。値: かがみ 1 で腰 −0.55m・上体 −68°・頭 −20°・膝 120° / 100°・脚 −60° / +20°、抱え直しで上体 +30°・頭 +12°、引くとき上体 +22°・腰 −0.06m・膝 +18°・脚 −14° / +10°。テスト 3 件。
- **直したあとの静止コマ**: うつ伏せの引き起こし（持ち上がり 0.43）で、敵が彼女の脇で片膝をついてかがみ、彼女は両手を床につく。Unity の #30〜#45 と同じ形。顔は床の横を向く（顔の向き 99°、うつ伏せの仕様で、Unity の注記どおり「顔は床の横を向く」）。仰向けの引き起こし（64 段目）は顔の可視率 1.00・向き 13°。
- **`GrabHand` / `PullAnchor` / `EnemyShoulder`**: Unity 側のランタイム全体を grep したところ、`GroundHaulUp.cs` の中でしか使われていない（姿勢や他のクラスが読まない）。見た目に効かないので移さない。
- **まだ**: 腹パン（`bellybody-*`）の sheet.png との見比べ、`OverheadHoldPose` / `WallAssistPose` の呼び出し、レーンの押さえつけのカメラ、馬乗りの打撃の 60fps での確認、（敵の VRM は Unity にも無い任意機能なので対象外、2026-11-25 訂正）。（**2026-11-26 訂正**: `OverheadHoldPose` / `WallAssistPose` は結線済み: `src/game/enemyFigureRunner.ts:349`（`solveOverheadHold`）・`:356`（`solveWallAssist`）を、壁拘束の間は毎フレーム呼ぶ（runner は `gameMain.ts` の frame から `f.runner.update`）。）
- **確認**: `npx tsc --noEmit`（エラーなし）/ `npx vitest run`（80 ファイル・1244 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### ゲーム側 67 段目: 腹パンの連撃が一発も当たっていなかったのを直す（2026-11-24）

Unity 版の `Verify/preview/bellybody-20261123-142205/sheet.png`（背後拘束の腹パン、約 9.5 秒・190 コマ）を読み、スパイクの静止コマと見比べた。見比べる前に、まず連撃そのものが動いていなかったので直した。

- **見つけた不具合（直した）**: 背後から掴まれて `heldPunch.isPerforming` が立っても、**打撃が 1 発も当たらなかった**（`comboHitsLanded` が 0 のまま、敵は通常の攻撃を繰り返すだけ）。原因は 4 つ重なっていた。
  1. `HeldBellyPunchDirector.update()` の Combo が空で、`orderNextPunch` がどこからも呼ばれていなかった。Unity の `UpdateCombo`（投げが着地したら同じ敵が 1 発目、命中を待ち、間をおいて次を発注、外れたら 1.2 秒でやり直し、上限で諦める）を `updateCombo` に移した。
  2. 投げの着地（`PlayerGrapple.heldThrowLanded`）を誰も購読していなかった。`onHeldThrowLanded` を足し、`GameSession` で配線した。
  3. 敵の `world.fist`（拳の位置）と `world.punchTarget`（狙い: 顔は頭、腹は腰と胸のあいだ）が `GameSession` で配線されておらず、`punchTouchesPlayer` が常に偽だった。`GameSession.enemyFist`（描画側の骨から渡す。無ければ狙いの座標を拳にする）と `punchTarget` を足し、`gameMain.ts` から実際の拳の骨を渡した。`rigBones` に胸も足した。
  4. `PlayerStats.position` / `forward` が同期されておらず、正面の敵を探せなかった（直前の段で `syncBody` に追加済み）。
- **直したあとの確認**: ヘッドレス（`gameSession.test.ts`）で、5 発すべてが当たり、崩れ → トドメ → ダウンまで通る。ブラウザの実際の拳の骨でも命中する（拳と狙いの隙間 0.15〜0.2m、命中半径 0.3m 以内）。
- **見比べて見つけた差（直した）**: Unity は連撃のあいだ、カメラが**彼女の顔と上半身へ大きく寄る**（顔が画面の大半）。スパイクは引いたままで、顔の大きさが 0.046 だった。`heldBellyPunchCamera.ts`（構図の計算）はあったが、どこからも呼ばれていなかった。`HeldBellyPunchDirector` に `isCameraActive` / `comboZone` / `impactPulse`（命中で 1、1/8 秒で 0）/ `finisherShotBlend`（トドメで全身ショットへ）を足し、`GameSession.driveHeldPunchCamera` が毎フレーム `holdFocus` へ渡す（崩れは 2.4 秒保持）。直したあとは顔の大きさ 0.203、画面内・遮蔽なし（可視率 1.00）。
- **見比べて、まだ違うところ**: 顔パンの命中の瞬間、彼女の頭が振られて顔の向きが 76〜81° になり、`readable`（60° 以内）は偽（`faceReading` の `readable: false`。顔は画面内で見えている）。Unity の sheet でも、命中の瞬間は顔が横を向く。彼女の姿勢の値（折れ・疲れ・持ち上げ・ぶら下がり）は `GameSession.heldPunchPose` で渡す形にしたが、`gameMain.ts` はまだ渡していない（0 のまま。寄りの微調整が無いだけ）。
- **テストの調整**: 「殴り続ければ敵を倒せる」の結合テストは、敵の拳が当たるようになったことで、画面端に張り付いた彼女へ画面外の敵が 1.1m から殴り続ける行き詰まりになった（素朴な操作のため。Unity にも画面外の敵を内側へ押し込む処理は無い）。このテストは「彼女の攻撃で倒せるか」を見るので、`enemyFist` を届かない位置にして被弾を切り離した。
- **被弾姿勢の値の配線（67 段目の続き）**: `GameSession.heldPunchPose` へ、`gameMain.ts` が `animator.held` の値（`HeldBellyPunchFold` / `Fatigue` / `CaptorLift` / `HeldBellyDangle` / `FinisherHoistWeight`）を渡す。顔の表情の環境（`PlayerFaceEnv.anim`）も、これまでゼロ固定だった held 系の値（衝撃・踏ん張り・ぶら下がり・怖がり・抱え上げ）を同じ `held` から渡すようにした。画では未確認（カメラの寄りの微調整と、顔の表情が変わるだけ）。
- **壁の手首固定・アシストの呼び出し**: `EnemyFigureRunner.applyHoldPoses` が、壁拘束の押さえ役に `solveOverheadHold`（`GrappleSession` の握り・拘束・貼り付き・投げ捨て・二人がかりの重みと、`strikeOf(who)` の打撃の経過・顔・振りかぶり）、二人目・三人目に `solveWallAssist`（`wallAssistGrip` 込み）を呼ぶ。テスト 1 件（握りの重み 0 では通常の姿勢のまま、1 で手首が 0.1m 以上動く。貼り付き前の Restrain でも落ちない回帰を含む）。**画で確認して不具合を 1 つ直した**: 最初の呼び出しは、握りが満ちて貼り付き前（Restrain）に `settleWrist`（彼女自身の骨を敵の手首へ寄せる処理）が位置だけの rig を受けて `updateWorldMatrix is not a function` で落ちた（単体テストは貼り付き後だけだったので通っていた）。彼女の腕は彼女側の姿勢が担当するので、押さえ役の呼び出しでは上腕を渡さない形にした。直したあと、ブラウザで Y 字（二人がかり、重み 1.0）まで例外なく通り、彼女の両腕が真横へ広がり左右の敵の手が手首に届く。顔は中央（可視率 1.00・顔の向き 7.9°・大きさ 0.14）。
- **レーンの押さえつけのカメラ（`PinHoldPose` の `HoldFocus`）**: `src/game/feel/lanePinCamera.ts`（`LanePinCamera`）に移した。膝が無いあいだは彼女の正面へ 0.30m ずらした寄り（距離 0.46・注視点 +0.08・ヨー −22°×向き）を毎フレーム `holdFocus` で保ち、膝が続く間（`kneePulse` > 0.05 で 0.22 秒、止まって 1.2 秒で 0.45 秒かけて戻す）は「二人の中点を斜め前（横 1.55m・関係軸方向 0.88m・高さ +0.38m）から見る」固定ショットへ寄る。注視点は顔（1.42m）と腹・膝の中点を 0.42 で混ぜ、顔が上で切れないようにしている。背後から次の敵が来る引き渡しの準備中は、彼女を中心に置いた寄り（距離 0.50）。`GameSession.driveLanePinCamera` が、壁以外の Pin で押さえている間だけ呼ぶ（腹パンの演出中は譲る）。テスト 5 件。**画でも確認した**（`?game&nowallpin`、掴みを Pin に固定して膝の 26 フレーム目の静止コマ）: 彼女が画面左、敵が右で、顔が大きく入り（顔の大きさ 0.13、可視率 1.00、顔の向き 53.5° で `readable`）、押さえつけの間 `lanePinActive` が立つ。
- **腹パンのトドメの静止画（67 段目の続き）**: ブラウザ（`?game&nowallpin`、背後の掴みを `J` で抜けて Back にする）で、顔パンの 5 発 → トドメの段階（Finisher、約 20 フレームで終わる）まで例外なく通り、ダウンまで至る。トドメの 8 フレーム目の静止コマ: カメラは全身ショットへ引き始め（`finisherShotBlend` 0.33）、拘束役が彼女を抱え、顔は画面内で遮られない（可視率 1.00）。ただし顔の向きは 89°、大きさ 0.09 で、`readable`（60° 以内）は偽。Unity の bellybody の sheet でも、命中・トドメの瞬間は顔が下を向く（#75 など）ので、同じ傾向だが、**Unity と同じ画かどうかの厳密な見比べはしていない**。引き渡し（HandOffWait → 次の敵が拘束を引き継ぐ）も、ブラウザで確認した（引き渡しの抽選は `GameSession.random` を 0 にして通した）: 拘束役が B → C に交代し、`isHandingOff` が立つ。確認で見つけた差を直した: Unity の `UpdateHandOff` は、カメラが演出の寄りから通常へ戻る（`IsFocusing` でなく、`EffectDistanceScale` が 1、`EffectPivotOffset` が 0）のを待つが、TS は `isCameraFocusing` が常に偽で待っていなかった。直前（寄りの途中）に引き渡すと、拘束役の体が顔を隠した（静止コマで顔の可視率 0.20、遮蔽は B）。`GameSession` で、カメラの `isFocusing` / 距離倍率 / ピボットの偏りから判定するようにした。直したあとの引き渡しは、待機 4 フレームで進み、顔の可視率 1.00。引き渡しの抽選は乱数次第で、成功しない回（そのままトドメへ進む）もある。
- **馬乗りの打撃の 60fps での確認（67 段目の続き）**: ブラウザで、倒した彼女（`forceDown`）の近くへ敵 A を置いて、`?game&nowallpin`・1/60 秒刻みで測った。**最初は全弾が外れていた**（4 発とも拳と頭の距離が打ち込みの終わりで 0.25〜0.38m、基準は 0.20m 未満）。原因は 2 つ。(1) 馬乗りと引き起こしが**同じ敵に同時にかかっていた**: `GameSession` は引き起こしを別に判定し、馬乗りの検索は引き起こし中でも走ったので、引き起こしの姿勢（`solveHaulUp`）が先に勝って馬乗りの腕が動かなかった。Unity は馬乗りの検索条件が `!Haul.Active`。`GameSession` で、引き起こし中は馬乗りの検索を止めた（テスト 1 件を足し、先に再現を確認した）。(2) 打撃の判定を `update` の中で前フレームの距離（進行 95%）で行っていた。Unity は LateUpdate で姿勢（進行 1.0）を当ててから測る。`GameSession.mountStrikeExternal` / `resolveMountStrike()` を足し、`gameMain.ts` が姿勢のあと同じフレームの距離で判定する。直したあとは、4 発とも命中（拳と頭 0.128〜0.156m、体力 100 → 92 → 84 → 76 → 68）。`mountCameraSession.test.ts` は同時にかかる不具合に頼っていたので、引き起こしの抽選を切る形に直した。なお、馬乗りの腕の向き（`aimMountArm` の `lookAt`）は疑って反転してみたが距離が変わらず、元に戻した（原因ではなかった）。引き起こしが選ばれる回（乱数）では、馬乗りは始まらず引き起こしになる（Unity と同じ）。
- **検証用の口**: `gameMain.ts` に `__manualFrames` と `__game.step(dt)` を足した（描画込みで 1 フレームずつ進める。ペインの rAF が遅くて実時間では測れなかったため）。
- **まだ**: 引き渡し・トドメのブラウザでの画（静止コマ）、`OverheadHoldPose` / `WallAssistPose` の呼び出し、レーンの押さえつけのカメラ、馬乗りの打撃の 60fps での確認、（敵の VRM は Unity にも無い任意機能なので対象外、2026-11-25 訂正）。（**2026-11-26 訂正**: `OverheadHoldPose` / `WallAssistPose` は結線済み: `src/game/enemyFigureRunner.ts:349`（`solveOverheadHold`）・`:356`（`solveWallAssist`）を、壁拘束の間は毎フレーム呼ぶ（runner は `gameMain.ts` の frame から `f.runner.update`）。）
- **確認**: `npx tsc --noEmit`（エラーなし）/ `npx vitest run`（82 ファイル・1274 件）/ `npx vite build` すべて通過。Unity 側（ryona-action）は、こちらからは書いていない。ただし 2026-11-25 の時点で、Unity のテスト実行が作ったとみられる未追跡ファイル（`MioPrototype/Assets/InitTestScene*.unity` と `.meta`、`.commandcode/`。計 53 行）が増えていた（追跡中のファイルの変更は無し）。

### 現在の確認結果（67 段目まで）

`npx tsc --noEmit`（エラーなし）/ `npx vitest run`（81 ファイル・1260 件）/ `npx vite build` すべて通過。Unity 側 `git status --porcelain` は空のまま。

### 画の並べ比較（2026-11-24 17:35）

Chrome ヘッドレスで `?animpose`（手書き版）と `?walladapter`（WallDirector 版）をそれぞれ 1280x720 で撮った（`shots/compare-animpose.png` / `shots/compare-walladapter.png`）。どちらも彼女の顔が画面中央に映り、HUD の顔可視率は 100%。`?walladapter` では緑（Tools）と紫（Grappler）の敵が彼女の左右に立ち、膝・二人がかりの進行も数値テストで確認済み。敵の骨格は 1.75m で画面を大きく埋めるため、彼女との大きさの比は調整の余地があるが、移植の動作自体は成立している。

### 証拠の画像（2026-11-25）

63〜67 段目で「画で確認した」と書いた場面の静止コマを、`shots/` に JPEG（1024×768、`?game&nowallpin` ほか、1/60 秒刻みで進めて撮影）で残した。撮影には `tools/shot-receiver.mjs`（ページの canvas を POST で受けて保存する開発用の小さなサーバ）を使った。

| 場面 | 画像 | 測った値 |
|---|---|---|
| 壁拘束 Y 字（二人がかり） | `shots/wall-ysplit-1.jpg` | 顔が中央、両腕が真横、可視率 1.0 |
| 壁拘束 三人がかり | `shots/wall-gang-1.jpg` | 連続で測ると可視率 0〜1.0（平均 約 0.6）、顔の向き 約 4° |
| 壁 投げ捨て（構え → 直後） | `shots/wall-toss-1.jpg` / `wall-toss-2.jpg` | 構えの瞬間は可視率 0（三人の背中に隠れる）、直後は 1.0 |
| 馬乗り（構え / 打ち込み / 戻し） | `shots/mount-windup.jpg` / `mount-strike.jpg` / `mount-recover.jpg` | 可視率 1.0、4 発とも命中（拳と頭 0.128〜0.156m） |
| 引き起こし（掴み / 持ち上げ / 起立） | `shots/haul-grab.jpg` / `haul-lift.jpg` / `haul-up.jpg` | 可視率 1.0 / 0.8 / 1.0 |
| 腹パン連撃（2 発目）・トドメ・引き渡しの待機 | `shots/belly-combo-hit2.jpg` / `belly-finisher.jpg` / `belly-handoff-wait.jpg` | 可視率 1.0（トドメは全身ショットへの切り替え 0.19） |
| レーン押さえつけ（開始 / 膝） | `shots/pin-lane-pre.jpg` / `pin-lane-knee.jpg` | 可視率 1.0 / 0.8（膝で顔の向き 63°） |
| 足取り | `shots/ankle-grab-30.jpg` / `ankle-grab-70.jpg` | 可視率 1.0 |

### Unity 版 sheet.png との見比べ（2026-11-25）

- **壁の二体目・Y 字**（`wallsplit-20261123-144832` の #219〜#250）: 同じ形（彼女の両腕が真横、顔が中央、左右の敵が腹を打つ）。差は、スパイクは背景が無地であることだけ。
- **壁 三人がかり**（同 #329〜#345）: 画の形は同じ（彼女が中央、両腕が真横、左右から敵が打つ）。顔の見え方は、2026-11-25 の Unity 測り直し（下の「Unity とスパイクの顔の可視率」）と同じ定義で比べると、**ほぼ同等**（readable が Unity 78% / スパイク 75%）。以前この行に書いた「Unity の 0.83〜0.96」は、`RequiredRatio`（テストの下限）の根拠にした別の測り方の値で、スパイクの平均可視率（0.46〜0.64）とは定義が違う比較だった。
- **壁 投げ捨て**: Unity の別撮影（`wallsplit-20261125-090033`、700 コマ）で、構えの瞬間（#528〜#532、約 0.25 秒）は拘束役の頭・肩・腕が彼女の顔の前に重なり、**Unity でも顔が隠れる**。スパイクの構えの瞬間（`wall-toss-1.jpg`、可視率 0）と同じで、**差ではない**（式も Unity の `PinHoldPose` と同じ）。
- **足取り**（`ankle-20261125-002608` の #5〜#25）: 同じ形（敵が低く膝をついて足首を掴み、彼女が前傾して両腕を前へ出す）。カメラはスパイクの方がやや引き。
- **腹パンのトドメ**（`bellybody-20261123-142205` の #120〜#130）: 同じ傾向（彼女が二体のあいだで前かがみ、顔は横〜下向き、寄りの画）。厳密な同条件の並置ではない。
- **腹パンの引き渡し**: Unity の追加撮影で見比べた（「腹パンの引き渡しの見比べ」の節。時間配分は近い）。

### Unity とスパイクの顔の可視率（同じ定義で、2026-11-25）

定義: 「readable」= 顔の可視率が `GoodVisible`（0.6）以上、かつ顔の向きが `FacingLimit`（60°）以内のコマの割合。Held の間の毎フレーム。Unity は `WallPinRuntimeTests.壁拘束の各段階で彼女の顔が画面に映っている`（親のセッションが測り直した。原文 `Verify/preview/unity-facevisible-wallpin.log`）、スパイクはブラウザの `faceReading()`（骨の実位置、1/60 秒刻み）。

| 段階 | Unity readable | Unity の内訳 | スパイク readable | スパイクの内訳 |
|---|---|---|---|---|
| 拘束・膝（Held、二人目なし） | 84%（2031/2431） | 隠れ 400（すべて拘束役）、最大角 54°、最悪 0.20 | 72%（481/671） | 隠れ 191（すべて拘束役）、向き超え 0、最大角 59°、最悪 0 |
| 二人がかり | 100%（2825/2827） | 隠れ 2、最悪 0.40 | 97%（409/422）※ | 隠れ 13（拘束役 10・アシスト 3）、最大角 52°、最悪 0 |
| 三人がかり | 78%（3085/3980） | 隠れ 329（アシスト 112・拘束役 176）、**向き超え 566**、最大角 122°、最悪 0.00 | 74%（370/500）※ | 隠れ 79（拘束役 42・アシスト 27・不明 10）、**向き超え 70**、最大角 94°、最悪 0 |

- **三人がかりは同等**（78% / 75%）。以前書いた「スパイクが低い」は、定義が違う比較（平均可視率 vs テストの下限）だった。遮蔽する敵の内訳も近い（Unity は拘束役が多め、スパイクも拘束役が多め）。
- ※ **被弾姿勢の配線のあとの値**（下の「被弾姿勢の配線」）。配線前は三人がかり 75%（向き超え 0、最大角 9°）、二人がかり 98%（最大角 19°）だった。
- **（配線前の所見）残る差は「うつむき」**: Unity は三人がかりのあいだ、彼女が頭を垂れて顔の向きが 60° を超えるコマが 566 あり（最大 122°）、読めないコマの主因の 1 つ。スパイクは顔の向きが最大 9° で、頭を垂れない。見た目の再現としては、スパイクは「垂れる姿勢」が足りない可能性が高い（原因は未調査。`HeldComboDangle` / 疲れ・崩れの姿勢が壁の三人がかりで効いているかを見る必要がある）。
- **拘束・膝の内訳**（スパイク、二人目が来る前の保持 659 フレーム）: 膝の瞬間（kneePulse > 0.05）は readable 80%（145 フレーム）、膝と膝のあいだの保持は 69%（514 フレーム、顔の向きの平均 47°）。保持中は可視率が 0.4〜0.6 の境界を行き来する（顔の 5 点のうち 1〜2 点を拘束役が遮る）。つまり**膝の画は Unity に近く、膝のあいだの保持で拘束役が顔の点を少し遮る**ぶんが差。カメラの式（`WallPinCamera` の `heldShot`、背の低い拘束役への寄せ `shortT` 込み）は Unity と同じで、拘束役の身長の揺れ・体の太さなど、式以外の違いかもしれない。原因は未特定。
- 拘束・膝は Unity 84% に対しスパイク 72%（拘束役が顔を隠すコマが多い）。サンプルの長さと打撃のタイミングが違うので、差の大きさは参考値。

### 腹パンの引き渡しの見比べ（2026-11-25、Unity の撮影 `belly-20261125-100344`、`-handoffchance=1` で強制）

Unity の sheet（260 コマ、0.05 秒間隔）の流れ: 連撃（#0〜#80、顔・上半身への寄り）→ 5 発のあとカメラが**通常の引きへ戻り**（#85）、約 5 秒、彼女を拘束役が持ったまま、残りの敵が位置を取り直す（#90〜#185、「受け渡し中」の表示）→ 新しい拘束役が彼女を受け持ち、**再び寄って次の連撃**（#190〜）。
スパイクの同じ区間の時間経過（ブラウザ、1/60 秒刻み。連撃の最後の命中を 0 として）:

| 経過 | 状態 |
|---|---|
| 0 秒 | HandOffWait に入り、拘束役が手を離す準備（`isHandingOff`）。カメラは寄りから戻り始める |
| 約 0.5 秒 | カメラが通常の距離（倍率 1.00）へ戻る |
| 約 1.0 秒 | HandOffWait が終わり（`handOffDelaySeconds` 1.0）、投げ待ちへ |
| 約 1.4 秒 | 元の拘束役が彼女を離す |
| 約 2.7 秒 | 新しい拘束役（C）が彼女を掴む |
| 約 5.1 秒 | 新しい連撃が始まる（Unity は約 5.5 秒） |

**時間配分は近い**（新しい連撃の開始 5.1 秒 / 5.5 秒）。引きの画で待つ構図も同じ（TS は 0.5 秒で通常距離へ戻る）。Unity の待機中に写る「寄ってくる動き」の細部（コマごとの位置）の並置比較はしていない。顔の可視率は、待機の引きの画では顔が小さいため、Unity の sheet では読めない（スパイクも同じ）。

### 手前の敵を透かす処理（OcclusionFade）の配線（2026-11-25）

`OcclusionFade`（敵が彼女とカメラの間に入ったとき半透明にする。Unity の sheet に半透明の敵が写っている）は移植済みだったが、**ゲームに繋がっていなかった**（`gameMain.ts` に呼び出しが無く、顔の可視率の遮蔽判定 `BlockingFigure.currentAlpha` も渡していなかった）。`gameMain.ts` に、敵ごとの `OcclusionFade`（メッシュごとに半透明のマテリアルへ差し替える `FadeRenderer`）と、毎フレームの入力（彼女・敵・カメラの位置、画面への投影、馬乗り・壁・二人がかり・拘束中の判定）を足し、`currentAlpha` を遮蔽判定へ渡した。`HeldBellyPunchDirector.currentPuncher` を足した（殴打役を近接フェードから守る）。単体テストは `OcclusionFade` 側に既にある。繋ぎ目（`gameMain.ts`）のテストは無く、ブラウザで例外なく動くことと、壁の測定が変わらないことだけ確認した。

### 拘束・膝の同条件の比較（Unity の `unity-kneeprobe` と、スパイクの最初の 5.3 秒、2026-11-25）

Unity のコマごとの記録（`Verify/preview/unity-kneeprobe/`、親のセッションが測定）と、スパイクの保持の最初の 318 フレーム（5.3 秒）を、同じ指標で並べた。

| 指標 | Unity（高い拘束役 1.85 / 低い 1.72） | スパイク（全員 1.75） | スパイク（拘束役 1.85 に変えた試験） |
|---|---|---|---|
| 膝の間の割合 | 35〜36% | 36% | 9% |
| 膝の間の readable | 56〜62% | 83% | 66% |
| 膝の外の readable | 94〜100% | 71% | 0% |
| 全体の readable | 82〜84% | 75% | 6%（隠れ 299 / 318） |
| カメラ（前方, 右, 高さ）の平均 | (1.89, 2.01, 0.92) / (1.35, 1.36, 0.77) | (1.58, 1.67, 0.84) | (1.91, 2.19, 0.92) |
| 拘束役の位置（前方, 右） | (0.38, 0.00) | (0.38, 0.00) | (0.38, 0.00) |
| 彼女の頭の高さ（足元から） | 1.28 | 1.28 | 1.29 |
| 視野角 | 40（テスト） | 32 | 32 |
| 1 秒ごとの readable（最初の 6 秒） | 100/100/85/77/60/100（高い拘束役） | 55/53/82/95/97/61 | 32/0/0/0/0/0 |

- **一致したもの**: 膝の割合（36%）、拘束役の位置（0.38, 0）、彼女の頭の高さ（1.28）。カメラの式は、拘束役を 1.85 にすると Unity の高い拘束役の平均（1.89, 2.01, 0.92）にほぼ一致した（1.91, 2.19, 0.92）。**背丈とカメラの式が原因ではない**という親のセッションの所見と合う。
- **ずれたもの**: スパイクは**膝の外**が悪い（71%、Unity 94〜100%）。Unity は最初の約 3 秒（膝の前）が 100% で、膝が始まる 3 秒ごろから落ちる。スパイクは最初の 2 秒が 55% 前後と低い（膝の前から拘束役が顔を隠している）。膝の間はスパイクのほうが良い（83% / 56〜62%）。
- **原因の診断（拘束役 1.85 の試験で見えた。訂正あり）**: 拘束役の手首が、彼女の手首（頭の上）に **0.32〜0.38m 届いておらず**、腕が水平に近い形で頭の高さを横切り、顔の前を隠している（画面で確認）。1.75 の保持でも同じ形（拘束役の肩 (−5.8, 1.26, 0.43) から彼女の右手 (−5.91, 1.55, 1.09) まで約 0.73m。拘束役の肩から手首は 0.52m で腕いっぱい。拘束役の上体はほぼ直立で、`TorsoPitch` は 9°、腰は z 0.48）。**前の版でここに書いた「`SettleWrist` を飛ばしているのが原因」は誤り**だった: Unity の `OverheadHoldPose` の `SettleWrist` は `weight >= 0.99 && adhere <= 0.01`（貼り付き前の Restrain の間だけ）で動くので、保持（Held、adhere = 1）の間は Unity でも働かない。姿勢の式（`BuildHeldPose` の壁押さえつけの上体・腰・膝）は Unity と同じ。背丈を 1.85 にすると腕の届きが悪化する（6%）ので、**背丈は 1.75 のまま**にしてある（`gameMain.ts` の `EnemyHeights`、理由をコメントに書いた）。
- **直せていない（切り分けに必要な材料）**: 同じ場面（Held の最初の 5 秒）の Unity の、拘束役の肩・手首と、彼女の手首（左右）のワールド位置。これが分かれば、「Unity でも手首は届かず腕が顔を横切る」のか、「Unity は届いている（彼女の手首が低い・近い、拘束役の腰が前へ出る）」のかが決まる。親のセッションに `unity-kneeprobe` の CSV へ追加するよう依頼した。視野角（Unity のテストは 40、スパイクの壁カメラは 32）の違いは、遮蔽の判定（点と形の交差）には影響しない。**未解決**として残す。

### 全場面の見比べ（Unity の撮影シナリオ 20 種、2026-11-25）— グループ 1（ゲームの中心）

方法: Unity の `unity-scenes-20261125`（実体は `Verify/preview/<場面>-20261125-*/sheet.png`、0.25 秒ごと）と、TS の同じ流れを `?game`（`&nowallpin`）で、場面ごとに「0.25 秒ごとの contact sheet」にして並べた（`tools/sheet-helper.js` でページの canvas を 1 枚にまとめ、`shots/scene-<場面>-ts*.jpg` に保存）。TS には Unity の `-wallpintest` などのテスト用起動オプションが無いので、場面ごとに JS で同じ状況を作った（`forceDown`、`forcedGrabKind`、`haul.shouldHaul`、`heldPunch.settings.facePunchChance`）。段階の境目で合わせ、顔の可視率は `faceReading()` の数字でも見た。

| 場面 | 結果 | 一致したところ | 差 / 直したこと / 未解決 |
|---|---|---|---|
| wallpin | **直した** | 追い込み → 押し付け → 座り込み → 起こされて両腕を頭上で押さえられる → 膝（5 回）。顔の可視率 0.2〜1.0（膝のとき低い） | **直した**: 座り込み（Lean / Regrip）で、Unity は彼女が壁際の床に座り込む。TS は腰が 0.82m で立ってかがむ程度だった。原因は、`gameMain.ts` が渡す `grappleView` に `isWallTransition` が無かった（アニメータが壁の移動・座り込みを読めず、座り込みの姿勢が掛からなかった）こと。`isWallTransition` / `captorCatch` / `wallEntrantPosition` を足し、座り込みの段階で腰 0.56m になった（実測）。背景は無地（Unity はビルの壁と空。差のまま） |
| wallsplit | 一致 | Y 字 100%、三人がかり 79%、投げ捨ての構えで顔が隠れる（Unity も同じ約 0.25 秒）。うつむき・遮蔽の内訳（前の節） | — |
| frontpin | 一致 | 正面から両手首を持つ、膝 5 回、膝のときカメラが寄る、最後に拘束が解けて引き。顔の可視率 ほぼ 1.0 | — |
| belly | 一致 | 5 発 → 崩れ → トドメ / 引き渡し（後ろ / 正面）。時間配分 5.1 秒 / 5.5 秒 | 前の節（引き渡しの見比べ） |
| bellybody | 一致 | 腹パン 5 発、折れ、トドメ、ダウン | 前の見比べ（67 段目） |
| face | 一致 | 顔パン 5 発（寄り）→ トドメ → 倒れる → 馬乗り。連撃 #0〜#85、馬乗り開始 約 7.25 秒（Unity 8.0 秒） | カメラの距離は同等（図の大きさの見かけの差は画面の縦横比） |
| facemount | 一致 | face の後半（倒れる → 馬乗り）と同じ | — |
| haul | **直した** | 仰向け: 敵が膝をつく → 脇の下を抱えて持ち上げる → 後ろから抱える。顔 1.0 | **直した**: 引き起こしが終わっても後ろ拘束へつながらず、彼女は倒れたまま引き起こしが繰り返された。Unity の `Finish()`（起き上がらせ → 後ろ拘束 / うつ伏せは押さえつけへ直接つなぐ）が未配線だった。`groundHaulController` に `onFinish`、`GameSession` で `endDownByHaul` → `grapple.begin(Back / Pin)` → `takeOverHold`。回帰テスト 1 件 |
| haulprone | 一致（1 件の差） | うつ伏せ → 持ち上げ → 押さえつけ（正面）へつながる（上の修正後） | **差**: 引き起こしのあとの押さえつけで、TS は彼女が拘束役に寄りかかって顔が隠れる（読める割合 約 35%）。Unity は直立して顔が見える。Unity は引き起こしの最初に 2〜3 人が寄って膝をつくが、TS は 1 人（AI の選び方）。**未解決** |
| mount | 一致 | 接近 → 跨る → ロール → 5 発（構え / 打ち込み / 戻し）→ 離れる。トップダウンの近いカメラ。60fps で 4/4 命中（前の節） | — |
| mountprone | 一致（1 件の差） | うつ伏せへの馬乗り（背中側に跨る、ロール、5 発）。顔は伏せで可視率 0.2〜0.6（Unity も髪で隠れる） | **差**: TS は #95〜#105 でカメラが寄りと引きを往復する（Unity は寄りを保つ）。**未解決**（馬乗りのカメラの再選択の可能性） |

- **直したもの（グループ 1）**: (1) 引き起こし → 拘束のつなぎ（`Finish`）、(2) `gameMain.ts` が `wallRestraintWeight` に握りの重みを渡していた（Unity は `GrappleSession.WallRestraintWeight` そのまま。座り込みの間から腕が上がる可能性）。
- **見つけた構造の欠け（グループ 3 に関わる）**: `pinballDirector.ts`・`wristPullDirector.ts`・`wristLockVisual.ts` は移植済みだが `GameSession` に配線されておらず、さらに `PlayerWristLock` 自体が未移植だった。→ 下の節で移植・配線した。
- `tsc`（エラーなし）/ `vitest`（81 ファイル・1261 件）/ `vite build` すべて通過。

### 全場面の見比べ — グループ 2・3 と、手首ロック・挟み撃ち・引き寄せの配線（2026-11-25）

**移植・配線したもの**: `PlayerWristLock`（`src/game/playerWristLock.ts`、`PlayerWristLock.cs` の逐語移植。付与・割る入力 8 回・4 秒で自然に外れる・掴まれたら輪を外して 1.5 秒だけ必要入力数を 1.3 倍・猶予中は付き直らない・割ったとき 2.5m 以内の攻撃役へ怯みだけの一撃）。`GameSession` に `wristLock` / `pinball` / `wristPull` を結んだ: 掴みの罰（`grapple.hooks.wristPenalty`）、敵の Tools 役の掴み（`world.wristLock`）、戦闘の入力（輪の間は攻撃入力が割る入力）、移動倍率（`motor.moveScale`）、HUD（「手首ロック — J/K/L で割る n/8」）、挟み撃ちの受け止め入力・カメラ（`holdFocus(0.46, …)`・締めのあと 1.2 秒の寄り）、`stats.hitReceived` から挟み撃ちへの命中の通知。`gameMain.ts` に `WristLockVisual`（光る輪）を付けた。起動オプション（Unity と同名）: `?game&wristlocktest` / `&pinballtest` / `&wristpulltest` / `&wristpullcounter`。

**検証用の措置（Unity との違い）**: `pinballtest` / `wristlocktest` のとき、配置・付与の 2 秒までは敵を固定する（`lockForHandOff(2.1)`）。TS は敵が 1.8 秒で先に掴んでしまい、場面にならなかったため。Unity は読み込み時間の分だけ敵の到着が遅れ、この競合が起きにくい。

**直した不具合（配線で見つけたもの）**: 挟み撃ちの開始で掴まれて動いた彼女の位置が、次のフレームでモーターの古い位置へ戻され、前の敵が彼女の位置に重なって（0.06m）起点の胸突きが空振りしていた。掴みの直後に body → モーターへ書き戻す。

**ブラウザでの実測（1/60 秒刻み、`__game.step`）**:
- wristlock: 2.02 秒で輪が付く → 移動倍率 0.7 → HUD「0/8」→ 8 回で割れる。輪は両手首に表示（`shots` ではなく画面で確認）。
- wristpull: 輪が付く 2.02 秒 → 引き寄せ役 A が来る 2.25 秒 → 3.15 秒で掴まれて正面拘束（輪は外れ、必要入力数 ×1.3）→ 膝 → 解放。Unity の流れ（`wristpull-20261125-141840`）と同じ形。
- wristpullcounter: 掴む瞬間の手前で頭突きが入り押し返される（3.2 秒・5.25 秒の 2 回）。輪は 6.03 秒で自然に外れる。
- pinball: 2.01 秒に前後 1.4m へ配置 → 起点の胸突きが当たる 3.01 秒 → ラウンド 1 → 2 → 挟み撃ち（3 発命中）→ 締め → 7.64 秒にうつ伏せでダウン。

| 場面 | 一致 | 差 | 直した | 未解決 |
|---|---|---|---|---|
| wristlock | 輪が付く・0.7 倍・8 回で割れる・HUD | Unity の撮影（`wristlock-20261125-141742`）は輪が付く前に敵が掴み、輪が写っていない（敵が先に掴んだように見える。原因の確認はしていない）。TS は検証用に敵を固定して輪を撮れる | 未配線・未移植を配線 | 輪の位置（背中側か）の見比べはしていない。アニメータに輪用の腕の姿勢は Unity にも無い |
| pinball | 起点の胸突き → 往復 → 挟み撃ち → 締め → うつ伏せ。順序は一致 | **所要時間**: TS は開始から 5.6 秒でダウン、Unity の撮影は約 14 秒。Unity の撮影の時刻は実時間でヒットストップ・スローを含み、TS の `step` はヒットストップを入れていない（`dt` 一定）ため、直接は比べられない（未検証）。**後ろの敵**: 最初の突き飛ばしまでに 1.7m 離れる（TS）。Unity は撮影を見ると近くに留まる。コードは同一（`TickStrafe`）で、原因は未特定。**カメラ**: TS は前後の中間を映すが、彼女が画面の端に寄る（TS #25〜#50）。Unity は彼女が中央 | 開始時の位置の巻き戻り | 上の 3 点（時間・後ろの敵・カメラ） |
| wristpull | 引き寄せ → 正面拘束（膝）→ 解放 → 再び壁拘束へ。形が同じ | 背景（TS は無地） | 配線 | — |
| wristpullcounter | 頭突きで押し返し → 再挑戦 → 輪が切れる | — | 配線 | — |
| bearhug | TS: 実際の正面の抱きつき（`grapple.begin(…, BearHug)`）で姿勢は出る | Unity の `-motionseq=5` は動き確認用の別カメラ（寄り）で、TS の実プレイのカメラ（引き）とは画角が違う。姿勢のコマごとの比較は**していない** | — | 寄りの画での比較 |
| ankle | 敵が膝をつく → 彼女が前へ踏み出す → うつ伏せに倒れる（順序・姿勢が一致） | Unity の撮影はカメラが近い（TS は引き）。Unity は他の敵が加わり倒れた後に馬乗りになる（TS は他の敵を固定して撮ったので出ない） | — | 画角（`-grappletest` のカメラが何か未特定。ThirdPersonCamera に足取り専用の分岐は Unity にも無い） |
| overhead | — | **比較していない**（TS に `-overheadtest` に当たる起動オプションが無い。頭上拘束は壁拘束の腕の姿勢として結線済み） | — | 比較 |
| idle | — | **比較していない** | — | 比較 |
| motionseq（10 モーション） | — | **比較していない**（TS に `-motionseq` が無い。`?animpose` は別のポーズ確認） | — | 比較 |

**撮影シート**: `shots/scene-pinball-ts.jpg`、`scene-wristpull-ts.jpg`、`scene-bearhug-ts.jpg`、`scene-ankle-ts.jpg`（ページを開いている間に実時間が進むため、シートの時刻は配置時刻からのおおよそ）。

**顔パン（三人がかり、TS 57% / Unity 37%）**: `CharacterAnimator.HeldPunch.cs` と `src/rig/heldPunch.ts` の数値定数を突き合わせた（Unity 51 個）。顔パンの首・体の定数は一致。一致しない数値（`StaggerTier` の 0.62 / 1.25 など）は別の場所に置いた定数で、差の原因は特定できなかった。**修正はしていない**（明確な差が見つからなかった）。

**グループ 1 の残り**:
- haulprone（引き起こし後の押さえつけで寄りかかり、顔が読めない約 35%）: **未解決**。拘束役 0.34m・腰 0.66・角度 56〜75° まで測ったが、原因は未特定（押さえつけの姿勢式は通常の frontpin と同じ）。
- mountprone（カメラが寄り・引きを往復、#95〜#105）: **今回は `GroundMountAttack` の保持判定と `lensLost` の再選択を Unity と突き合わせていない**。未解決のまま。

### 生ボーンでの姿勢のおおよその見積もり（実装はしていない）

いまは `vrm.humanoid.resetNormalizedPose()` のあと、**正規化ボーン**（`getNormalizedBoneNode`）へ回転・位置を書いている。「生ボーン」は VRM 実体のボーン（`getRawBoneNode`）へ直接書く方式として見積もる（以下は感覚的な見積もりで、試作はしていない）。
- **作業量**: 姿勢の書き込み先（`ProceduralRig` / `vrmRigAdapter` の書き込み部）を差し替える層で、既存の姿勢式はそのまま使える。数日（2〜4 日）の見込み。テストの更新も含む。
- **難しい点**: (1) 正規化ボーンは VRM ごとの休止姿勢の差を吸収している。生ボーンへ書くには各ボーンの休止回転（ローカル）を掛けて変換する必要があり、ここが主な手間。(2) VRM 0.x と 1.0 で向きが違う（Z 反転）。いまはシーンが Unity 空間（左手系）で、左右の入れ替えの処理（腕の左右が逆になる問題）とも絡む。(3) スプリングボーン（髪）が生ボーンの動きに追従するので、見た目の再確認が要る。(4) 表情・視線の書き込み先（`VrmFaceSink`）は別系統なので影響は小さい。
- **得られるもの**: 正規化の補正で失われる骨ごとの個体差（肘の向きなど）を Unity に近づけられる可能性。ただし、正規化ボーンのままで Unity の測定値（手首の差 0.35m など）と一致が取れている部分もあり、必要性は未確認。

### 三人がかりのうつむきと視野角（Unity の `unity-gangprobe` と並べる、2026-11-25）

- **視野角**: Unity のゲームの実際の値は **40**（`Prototype.unity` のメインカメラの `field of view: 40`。壁拘束の間も毎フレーム 40.0 を記録）。スパイクの `FOV` を 32 → 40 にした（`gameMain.ts`、`GameSession` の既定値も 40）。読める割合には影響しない（前の測定で確認済み）が、彼女の大きさの見え方が Unity と同じになる。
- **うつむきは差ではない**: Unity の「顔の向き 60° 超」は、数え方の違いで見かけの数が違っていた。Unity のテストは約 500 fps 相当（7.9 秒に約 4100〜4300 コマ）、スパイクは 60 fps（約 500 コマ）。**割合は同じ**（Unity 14〜19%、スパイク 16%）。
- 打撃の種類別（三人がかり、スパイクは 512 コマ、同じ分け方）:

| 打撃の種類 | コマの割合 Unity / スパイク | 向き 60° 超 Unity / スパイク | readable Unity / スパイク |
|---|---|---|---|
| 蹴り | 48% / 49% | 13% / 10% | 87% / 90% |
| 腹パン・膝 | 30% / 29% | 4% / 5% | 84% / 78% |
| 腹パン + 顔パン（同時） | 12% / 11% | 51% / 47% | 38% / 40% |
| 顔パン | 10% / 11% | 52% / 41% | 37% / 57% |
| 全体 | — | 17〜19% / 16% | 75〜77% / 77% |

- 1 秒ごとの 60° 超（Unity tall: 17 / 26 / 21 / 19 / 0 / 19 / 4 / 44%、スパイク: 18 / 27 / 20 / 0 / 12 / 0 / 18 / 0%、最後の 0.5 秒は 81%）。山の位置は近いが、タイミングは同じ値ではない（打撃の順序は乱数で変わる）。最後の締めが最も読みにくい点は同じ。
- 顔パンの間は、スパイクのほうが読める（57% / 37%）。向き 60° 超（41% / 52%）と平均角（47° / 58°）もやや小さい。顔パンの首の反動の強さ（`HeldFacePunchImpulse` の 62°）は Unity と同じ式なので、サンプルの偏り（顔パンの数・順序）の可能性が高い。**差として記録するが、直さない**。

### 拘束・膝の間の手首の差を直した: 腕を当てる順序（2026-11-25）

Unity の `EnemyFigure` は `PinHoldPose`（膝の合わせ。腰を動かす）を `OverheadHoldPose`（腕）より先に AddComponent する。LateUpdate は追加順なので、**腕は腰が動いたあとの肩で狙う**。スパイクは逆（腕を先に当ててから膝の合わせで腰を動かす）で、膝のあいだ、腰の動きで手が彼女の手首から離れていた。`enemyFigureRunner.ts` で、拘束役の壁の腕（`wallArms`）を、膝の合わせ（`alignPinKnee`）のあとに呼ぶ形に直した（アシストは従来どおり）。

| 指標（保持の最初の 5.3 秒） | Unity | 直す前 | 直した後 |
|---|---|---|---|
| 全体の readable | 84% | 77% | **83%** |
| 膝の間の readable | 56〜62% | 50% | 65% |
| 膝の外の readable | 94〜100% | 93% | 93% |
| 膝の間の手首の差 | 0.35m | 0.52m | **0.35m** |
| 膝の外の手首の差 | 0.16m | 0.14m | 0.14m |
| 拘束役の手首の高さ（膝の間） | 1.42〜1.46 | 1.58 | 1.37 |
| 保持 / 二人がかり / 三人がかりの readable | 84 / 100 / 78% | 85 / 100 / 80% | 89 / 100 / 79% |

膝の間の手首の差は Unity に一致した。単体テストは無い（順序は `EnemyFigureRunner` の結線なので、実測で確認した）。

### 腹パンの引き渡しのコマごとの見比べ（Unity の `belly-20261125-100344`、後ろ拘束へ渡す、2026-11-25）

Unity の `f_*.png`（0.05 秒間隔）の要所と、スパイク（連撃の最後の命中から 0.5 / 1.5 / 3.5 / 4.5 秒、`shots/handoff-ts-*.jpg`）を並べた。

| 時刻（最後の命中から） | Unity | スパイク |
|---|---|---|
| 約 0.5 秒（Unity #90 付近、4.5 秒） | カメラが引き、元の拘束役が後ろから持ったまま、次の敵が正面で拳を構える | HandOffWait、元の拘束役（A）が持ったまま、カメラが通常の距離へ戻る |
| 約 1.5〜2 秒（Unity #120、6.0 秒、「受け渡し中」） | 彼女は一度自由になり、元の拘束役が後ろでよろめき、ほかの二人が寄る | 彼女は自由、元の拘束役（A）が前かがみによろめき、新しい敵（B）が寄る |
| 約 3〜4.5 秒（Unity #150、7.5 秒、「投げまで 1.1 秒」） | 新しい拘束役が後ろから持つ、ほかの敵は離れて待つ | 新しい拘束役（C）が後ろから持つ、ほかの敵は離れて待つ（`handoff-ts-270.jpg`） |
| 約 5.5 秒（Unity #190、9.5 秒） | 彼女の顔と上半身へ寄って、次の連撃（「顔面 0/5」） | 新しい連撃が始まる（約 5.1 秒、前の測定） |

流れ・位置・カメラの引き／寄りは**同じ**（元の拘束役が離れて彼女が一度自由になり、新しい拘束役が後ろから持つ）。時間は新しい拘束役の確定が乱数で前後する（スパイクの別の実行では約 2.7 秒、今回は 4.5 秒までに確定）。Unity の HUD（「受け渡し中」「投げまで」）はスパイクの HUD の別の文言。**差は見つからなかった**。

**押さえつけ（正面）へ渡す場合**（Unity の `belly-20261125-100418`、`-handoffchance=1 -handoffkind=pin`）: Unity は連撃（#0〜#80）→ 引き（#85〜#130、「受け渡し中」）→ #135（6.75 秒）に新しい拘束役が**正面から**彼女の手首を持ち、ほかの敵は右で待つ、中景の画（#200 以降は押さえつけの膝）。スパイクは `GameSession` に起動オプション `-handoffkind=pin|back`（Unity の `GrappleHandOff` と同じ）を足して撮った（`shots/handoffpin-ts-150.jpg` / `330.jpg`）: 連撃の最後の命中から約 1.0 秒で掴みの種類が Pin に切り替わり、拘束役が正面で彼女の手首を持ち、ほかの敵が右で待つ。顔の可視率は 1.0 / 0.8 / 1.0（150・240・330 フレーム）。構図・役の配置は**同じ**で、カメラはスパイクのほうがやや寄っている。差は見つからなかった。

### 拘束・膝の最新値（左右の入れ替えと背丈のあと、Unity の `unity-kneeprobe(2)` と並べる、2026-11-25）

| 指標（保持の最初の 5.3 秒） | Unity（高い拘束役 1.85） | スパイク |
|---|---|---|
| 全体の readable | 84% | 77% |
| 膝の外の readable | 100% | 93% |
| 膝の間の readable | 56% | 50% |
| 膝の外の手首の差 | 0.16m | 0.14m |
| 膝の間の手首の差 | 0.35m | 0.52m |
| 肩の高さ（0〜1 秒 / 4 秒目） | 1.36 / 1.20 | 1.34 / 1.20 |
| 拘束役の手首の高さ（膝の外） | 1.46〜1.52 | 1.48 |
| 1 秒ごとの readable | 100/100/86/79/61/100 | 100/100/83/55/58/44（最後の 1 つは 18 フレームだけ） |

- 膝の外の手首の差・肩の高さ・手首の高さは Unity に一致した。**膝の間の readable は 50% / 56% とほぼ一致、膝の間の手首の差だけ 0.52m / 0.35m とずれ**が残る（彼女の手首までの必要な距離がスパイクのほうが約 0.1m 長い。肩の高さは同じ）。膝の合わせ（`alignPinKnee`）か、膝のときの彼女の手首の貼り付き方の違いが候補。**未解決**（差は小さく、顔の読める割合はほぼ一致している）。
- **視野角**: Unity のテストは 40、スパイクは 32（のちに 40 に合わせた。上の節）。スパイクの視野角を 40 にして同じ測定をやり直したところ、読める割合は**1 コマも変わらなかった**（保持 85% / 二人がかり 100% / 三人がかり 78%、膝の間 50% / 外 93%、1 秒ごとも同じ）。視野角は遮蔽の判定（点と形の交差）に影響しないので、**読める割合の差の原因ではない**。画角の見え方（彼女の大きさ）の違いは残る。Unity のゲームの実際の視野角は 40（のちに確認。上の節）で、スパイクも 40 に合わせた。

### 壁の腕の左右が逆だった: 二人がかりの遮蔽の原因（2026-11-25）

腕の修正（下の節）のあと、二人がかりの顔の可視率が 97% → 55% に下がった（Unity 100%）。画で見ると、二人の敵が彼女の**反対側の手首**へ腕を伸ばし、腕が顔の高さを横切っていた（拘束役 A は彼女の +x 側にいるのに、右手首が −x 側の手へ向かう）。座標の確認（二人がかりの 1 コマ）: 彼女の手 L (−6.41, 1.32, 0.48) / R (−5.59, 1.32, 0.47)、A の手首 R (−6.03, 1.31, 0.45)（顔の位置）。

- **原因**: VRM は three.js の右手系、Unity は左手系で、同じ座標でも左右の手の位置が逆になる（`UTransform` の x 反転と同じ種類）。`TargetRig` の `lHand` / `rHand` などは VRM の骨のワールド位置をそのまま渡していたので、Unity の式の左右の対応（拘束役の左手 ↔ 彼女の右手、二人がかりで残る右手 ↔ 彼女の左腕）が、実際の左右と逆になり、近い手の代わりに遠い手を掴みに行っていた。
- **直し**: `enemyFigureRunner.ts` の壁の腕（手首固定・アシスト）へ渡す彼女の左右（手・前腕・上腕）を入れ替えた。壁以外（引き起こし・馬乗り・押さえつけ・足取り）の呼び出しは、画で確認済みなので触っていない。
- **直したあとの実測**（同じ定義）: 二人がかり **100%**（隠れ 0、最悪 0.8、Unity 100%）、拘束・膝 85%（Unity 84%）、三人がかり 80%（Unity 78%）。**3 段階とも Unity と一致した。**

### 壁の顔の可視率（腕の修正のあと、同じ定義、2026-11-25）

| 段階 | Unity readable | スパイク（修正前） | スパイク（修正後、背丈 1.85 / 1.79 / 1.72） | スパイク（修正後、全員 1.75） |
|---|---|---|---|---|
| 拘束・膝（保持） | 84% | 72〜73% | **85%**（隠れ 104、すべて拘束役） | 70% |
| 二人がかり | 100% | 97% | **55%**（隠れ 191: 拘束役 164・アシスト 27） | 65%（アシスト 79・拘束役 70） |
| 三人がかり | 78% | 74〜75% | **81%**（隠れ 41、向き超え 67、最大角 94°） | 82% |

- 保持と三人がかりは Unity に一致した。二人がかりは、この表の時点では Unity（100%）より低い（55%）が、**左右の入れ替えで 100% になった**（上の節）。修正前の 97% は、腕が狙いへ向かわず（ぶら下がったまま）、打つ腕・構えが顔の前に出なかったための見かけの値で、背丈（1.75 でも 65%）ではなく**腕が実際に動くようになった**影響。二人がかりの正面ショットで、拘束役とアシストの体・腕が顔を遮る。Unity は隠れ 2 / 2827。同じ段階の、拘束役・アシストの位置と手首・肩を Unity で測らないと、どちらの位置・姿勢がずれているか切り分けられない。（上の節で解決した。）

### 拘束・膝: 壁の腕が狙いへ向かわない不具合を直した（2026-11-25、Unity の `unity-kneeprobe2` の肩・手首の測定で見つけた）

Unity の測定（親のセッション）: 拘束役の手首は、膝の外で 彼女の手首と 0.16〜0.22m、膝の間で 0.35〜0.39m 離れる（届かないこと自体は Unity でも同じ）。ただし**手首の高さは 1.42〜1.52m（頭より約 0.2m 上）で、腕は彼女の手首へ向かって上へ伸びる**。スパイクは手首の高さが 1.23m（肩と同じ高さ）で、腕が水平に頭の高さを横切っていた。

- **原因**: `wallHoldPoses.ts` の `aimArm`（壁の腕の狙い。手首固定・アシスト・二人がかりの打撃・空き手の構えがすべて通る）の `upper.quaternion.slerpQuaternions(prevUpper, upper.quaternion, weight)` が、三つ目の引数に**自分自身**を渡していた。three.js の `slerpQuaternions(qa, qb, t)` は先に自分を qa で上書きするので、qb が自分だと結果は常に qa（元の姿勢）になり、**上腕の IK の結果が捨てられていた**（肘だけが狙いの回転になり、腕がぶら下がったまま）。孤立した試験で、狙いを (−5.91, 1.54, 1.08) にしても手首が高さ 0.87m でぶら下がったままで気づいた。`backHoldPose.ts` は狙いの回転を複製してから渡していて、同じ不具合は無かった。
- **直し**: 狙いの回転（上腕・肘）を先に複製してから slerp する。回帰テスト 1 件（手首固定が手首を上へ 0.4m 以上伸ばし、狙いへ 0.45m 以内に近づける）。既存の壁の腕のテストは「肩から手首までの距離が 0.35m 以上」しか見ていなかったので通っていた。
- **直したあとの実測**（ブラウザ、保持の最初の 5.3 秒、Unity と同じ背丈 1.85 / 1.79 / 1.72 にして）:

| 指標 | Unity（高い拘束役 1.85） | スパイク（修正前、1.75） | スパイク（修正後、1.85） |
|---|---|---|---|
| 全体の readable | 84% | 75%（1.85 にすると 6%） | 75% |
| 膝の外の readable | 100% | 71% | 91% |
| 膝の間の readable | 56% | 83% | 47% |
| 膝の外の手首の差 | 0.16m | 0.33m | 0.20m |
| 膝の間の手首の差 | 0.35m | — | 0.54m |
| 1 秒ごとの readable | 100/100/86/79/61/100 | 55/53/82/95/97/61 | 100/100/78/52/55/44 |
| カメラ（前方, 右, 高さ） | (1.89, 2.01, 0.92) | (1.58, 1.67, 0.84) | (1.89, 2.03, 0.92) |

- **一致したもの**: カメラ（Unity と同じ背丈にしたので一致）、最初の 2 秒（100%）、膝の外の手首の差（0.20 / 0.16）、膝の割合（36%）。背丈を Unity と同じにしても顔が崩れなくなったので、`gameMain.ts` の `EnemyHeights` を [1.85, 1.79, 1.72] にした。
- **残る差**: 膝の間の手首の差（スパイク 0.54m / Unity 0.35m）と readable（47% / 56%）、4 秒目以降の readable（52〜44% / 79〜100%）。膝のとき拘束役の肩が Unity より低い（スパイク 1.08m / Unity 1.12〜1.28m）。膝の沈み量（`HipsY −0.26`）の定数は同じなので、膝の合わせ（`alignPinKnee`）か、彼女の手首が壁へ貼り付く時間変化の違いが候補。**未解決**として残す。
- 同じ不具合は、壁の二人がかり・三人がかりの打撃の腕（`wallSplitPunch` / `wallSplitGuard`）とアシストの腕にも効いていたはずで、これらの見た目（打つ腕が拳を腹へ届ける）が直った可能性が高い。画での再確認は、三人がかりの可視率の再測定（下）だけ。

### 拘束・膝（Unity 84% / スパイク 72〜73%）の切り分け（2026-11-25）

- Unity の材料（親のセッション）: 敵の背丈は全員 1.75（役割の上書き無し）、壁拘束のカメラの `shortT` ≈ 0.57 も同じ。TS も `heightOf: () => 1.75` で同じ。
- 拘束役の立ち位置（`TryWallPin` の `playerRadius` 0.46 / `captorGap` 0.38、`WallCaptorTravel` の各段階の値）は、Unity と TS で**同一**（コードを読んで確認）。
- 内訳の形も同じ: Unity 隠れ 400 / 2431（すべて拘束役）、向き超え 0、最大角 54°、最悪 0.20。スパイク 隠れ 180 / 671（すべて拘束役、`OcclusionFade` の配線後）、向き超え 0、最大角 59°、最悪 0.20。差は「拘束役が顔を隠すコマの割合」だけ（Unity 16% / スパイク 27%）。
- `OcclusionFade` は Unity でも壁拘束中の拘束役を透かさない（`wallShot` と `heldParticipant` で対象外）ので、遮蔽が残るのは同じで、配線しても割合は変わらなかった（72% → 73%）。
- したがって、カメラ・位置・向きの式は原因ではない。残るのは拘束役の腕が彼女の手首に届かないこと（上の「同条件の比較」）。

### 被弾姿勢の配線（2026-11-25、うつむきの差の原因）

三人がかりで頭を垂れない原因は、**被弾の姿勢を起動する呼び出しがゲームに繋がっていなかった**ことだった。`CharacterAnimator.poseGrabbed`（腹で折れる・顔パンで首が弾かれる・グロッキーでずり落ちる）の式は移してあったが、それを起動する `PlayHeldBellyPunch` / `PlayHeldFacePunch` / `PlayHeldThrowLead` / `ClearHeldGroggy` / `SetFinisherHoist` / `SetFinisherBuckle` を、`WallDirector`（壁の二人がかり・三人がかり）も `HeldBellyPunchDirector`（背後の腹パン連撃・トドメ）も、ゲームでは呼んでいなかった（`WallDirector` の env に animator が無く、ディレクターの環境は `setFinisherHoist: () => {}` のまま）。直した:
- `HeldBellyPunchDirector` に `env.anim`（`HeldPunchAnim`）を足し、Unity の `OnHitReceived` と同じ値で起動する: 腹は折れの長さを次の一発の間隔から逆算（`(gap + 0.26) / 0.72`）、深さはその一発の強さ（0.80〜1.60）、疲れは腹パンの回数（1→4）、顔は首の反動（打つ側の前 × 0.55 − 外側）と秒数（`hitPoseSeconds` / `gap + 0.70`）。次の一発までの間は、折れの拍（`liftBeat`）が決める。投げの着地では、グロッキーを消し、腹なら腹を差し出す体勢（`PlayHeldThrowLead`）へ。トドメの命中は、崩れの姿勢を残す（`keepGroggy`）形で起動（顔 0.85 / 回避の顔 0.42 / 腹 1.00・1.95）。
- `GameSession.heldAnim`（描画側が付ける）を経由して、`WallDirector` の animator（壁の腹パン・顔パンの被弾）と、トドメの構え・崩れ（`setFinisherHoist` / `setFinisherBuckle`）へ繋いだ。`gameMain.ts` が `CharacterAnimator` の `held` へ渡す。
- テスト 3 件（投げの着地、腹パンの折れの値と finalHit、顔パンの首の反動の向き）。

直したあと、三人がかりの彼女は壁をずり落ちて頭を垂れる（`shots/wall-gang-2.jpg`）。同じ定義の readable は 74%（Unity 78%）、顔の向きが 60° を超えるコマは 70（Unity 566）、最大角 94°（Unity 122°）で、Unity に近づいた。まだ Unity ほど向きは崩れない（同じ値・同じタイミングの並置比較は未）。

### 壁拘束の顔の可視率の内訳（2026-11-25、ブラウザで 1/60 秒刻み・段階ごとに集計）

| 段階 | フレーム | 平均 | 最小 | 0.5 未満 |
|---|---|---|---|---|
| 1 掴み | 14 | 0.83 | 0.6 | 0 |
| 2 持ち上げ（Rise） | 28 | 0.25 | 0 | 24 |
| 3 投げつけ | 18 | 0.70 | 0.2 | 2 |
| 4 叩きつけ | 8 | 0.88 | 0.6 | 0 |
| 5 傾き / 6 持ち直し | 35 / 17 | 1.00 / 1.00 | 1 / 1 | 0 |
| 7 押さえ（Restrain） | 32 | 0.95 | 0.8 | 0 |
| 8 押さえつけ（一人目だけ） | 725 | 0.61 | 0 | 190 |
| 8 Y 字（二人がかり） | 368 | 0.98 | 0.4 | 7 |
| 8 三人がかり | 512 | 0.58 | 0 | 128 |
| 9 投げ捨ての構え | 16 | 0.08 | 0 | 15 |

- 三人がかりの別の 400 フレームで、可視率 0.5 未満の 102 フレームの遮蔽の内訳: **顔パンの最中が 57 フレーム**（打つ腕・体が顔の前を通る。拘束役 43 / 二人目 14）、**顔パン以外が 45 フレーム**（二人目 38 / 拘束役 7 の体が隠す）。前者は打撃の形そのもので、Unity も同じ動きのはず（Unity の測定 0.83〜0.96 の測り方・タイミングが違う可能性）。後者の 45 フレームは、二人目の立ち位置とカメラの組み合わせで隠れており、**Unity の `WallSplitCamera` と同じ式で動いているので原因は未特定**。
- **三人がかりの打撃の種類ごと**（500 フレーム、別の実行）: 腹パン 148 フレーム（平均 0.55、0.5 未満 57）、顔パン 54（0.64、23）、腹パン + 顔パンの同時 57（0.46、32）、膝・蹴り 239（0.60、17）、打撃なし 2（0.80、0）。つまり三人がかりは**ほぼ全フレームが打撃中**（498/500）で、可視率が低い瞬間はどの種類の打撃でも起きる（腹パンの腕・体が胸から顔の前を通る）。打撃のない保持中に隠れる瞬間は、この実行では 0 フレーム。したがって前の「顔パン以外の 45 フレーム」は、顔パン以外の打撃（腹パン・膝）の最中だった。
  原因の切り分け（カメラの置き方か、打つ腕の通り道か）は、Unity のランタイムが無いとこちらからは決められない。Unity の測定値 0.83〜0.96 は、測るタイミング（打撃の合間）が違う可能性がある。**差として残す**。
- 持ち上げ（段階 2）と投げ捨ての構え（段階 9）の顔の隠れは、スパイクの `WallPinCamera`（Unity の `PinHoldPose` の壁の投げ捨てのショット、`target + (−2.70, 0.52, −2.20)`）の式が同じなので、**Unity の設計どおりの可能性が高い**が、Unity 側に該当の sheet が無く、確認できていない。直していない。

### 移植の状況（2026-11-25。「完了」とは書かない）

**位置づけ**: 実装できるものは実装し、Unity の測定（親のセッションが取った `unity-kneeprobe` / `kneeprobe2` / `gangprobe`、sheet.png、撮影）と同じ定義で見比べて、差が見つかったものは直した。**「完了」とは書かない**。全場面の同条件の並置比較（同じカメラ・ライト・フレーム）は**まだしておらず**、これをやるかどうかは**ユーザーが決める**（2026-11-25 に親のセッションが訂正: 「一区切りにする」というユーザーの指示は出ていない。「全場面の並置比較を始めない」は親のセッションの提案）。敵の VRM は移植の対象外（Unity 版にも素材が無い任意機能）。

Unity 側ランタイムの主要領域（Core / Rig / Game / Feel / Config / 入力 / 音 / UI の状態と表示内容）は TypeScript へ移してあり、`?game` でブラウザ上でプレイできる。確認結果: `npx tsc --noEmit`（エラーなし）/ `npx vitest run`（81 ファイル・1260 件）/ `npx vite build` すべて通過（2026-11-25、実行して結果を読んだ）。

**済み**（テストあり、画像を `shots/` に残したもの）: 壁拘束の流れ（押し付け → 膝 → 二人目 → Y 字 → 三人がかり → 投げ捨て）、背後の掴みと腹パン連撃（投げ → 5 発 → 崩れ → トドメ → 引き渡し、顔パン・腹パン）、馬乗り（打撃は 60fps で 4/4 命中）、引き起こし、レーンの押さえつけ（膝のカメラ込み）、足取り。壁の手首固定・アシストの腕、レーン押さえつけのカメラ、腹パン連撃のカメラの呼び出しも足してある（67 段目）。

**差が残っているもの / 見比べできていないもの**:
- 壁の顔の見え方は、同じ定義で Unity と一致した（拘束・膝 83〜89% / 84%、二人がかり 100% / 100%、三人がかり 77〜79% / 75〜78%）。三人がかりのうつむき（顔の向き 60° 超）は割合が一致（Unity 14〜19% / スパイク 16%）で、差ではない。顔パンの間だけスパイクがやや読める（57% / 37%）。
- （投げ捨ての構えで顔が隠れるのは Unity も同じ（約 0.25 秒）で、差ではない。2026-11-25）
- 腹パンの引き渡し: 後ろ拘束へ渡す Unity の撮影（`belly-20261125-100344`）とは、コマごとに見比べて差が見つからなかった（上の節）。押さえつけ（正面）へ渡す `belly-20261125-100418` も見比べて、差は見つからなかった。
- 全場面の見比べ（20 種）: グループ 1 と、グループ 3 の wristlock / pinball / wristpull / wristpullcounter、グループ 2 の bearhug / ankle は実施した（上の節）。**overhead / idle / motionseq は未実施**。pinball の所要時間・後ろの敵・カメラ、haulprone、mountprone、bearhug の寄りの画は差が残っている。
- Unity 版との同条件（同じカメラ・同じライト・同じフレーム）での厳密な並置比較は、全場面ではしていない。

**未**（コードが無い・足りない）:
- 敵の VRM（`EnemyVrm`）: **移植の対象外**。Unity 版でも `enemy_v1.vrm` を置いたときだけ効く任意機能で、素材は一度も入っておらず、Unity 版の敵も実際にはプリミティブのロボット（2026-11-25 訂正: 以前は「素材が無いので未」と書いていたが、未移植ではない）。将来 `enemy_v1.vrm` を用意するなら、そのとき骨を写す部分を足す。
- `IdlePose` / `LoadingScreen` / `RenderSetup` / `VrmLoadGate`（Unity の `Runtime/` 直下の小さな本体クラス）: 下の「小さな本体クラスの扱い」を参照（吸収済み / 別の形で吸収 / 移さない）。

### 小さな本体クラスの扱い（`Runtime/` 直下の 4 つ）

| Unity | 扱い | 理由 |
|---|---|---|
| `IdlePose`（105 行） | **吸収済み** | 腕を下ろす立ち姿は `CharacterAnimator` の `PoseIdle`（`ArmIdleUpper` / `ArmIdleFore`）が作る。胸の呼吸（0.9°・1.15 の揺れ）は `src/rig/idlePose.ts` に移した（65 段目）。 |
| `LoadingScreen`（101 行） | **別の形で吸収** | `index.html` の `#loading`（「VRM を読み込み中…」）を VRM が読めたら消す。フェード（0.25 秒）は無い。 |
| `RenderSetup`（49 行） | **別の形で吸収** | Unity の品質設定（影の解像度・カスケード）と光の仰角 60° / 方位 −25° の指定は、`gameMain.ts` の `renderer.shadowMap` と太陽光の設定（影 2048・柔らかい影）が担う。値は 1 対 1 ではない。 |
| `VrmLoadGate`（18 行） | **移さない** | UniVRM の読み込みを 1 本に絞る関門（プレイヤーと敵が同時に読むと 2 コアを占有して固まる）。ブラウザの `GLTFLoader` は非同期で、読むのは彼女の VRM 1 体だけ（敵は VRM を使わない）ので不要。敵の VRM（Unity にも無い任意機能）を将来入れるときに、必要なら足す。 |

## このスパイクでやっていないこと（最終状態）

- Unity 版との同条件（同じカメラ・同じライト・同じフレーム）での厳密な並置比較。スパイク側の `?animpose` と `?walladapter` の並べ比較は実施済みで、Unity の既存 `Verify/preview` との目視比較にとどまる。
- 生ボーンでの姿勢（スパイクは正規化ボーンで書いた）。見積もりは「生ボーンでの姿勢のおおよその見積もり」の節。
- 敵の VRM: やっていないのではなく**対象外**（Unity 版にも無い任意機能。2026-11-25 訂正）。
- 本番ビルドの実機配信（`npm run build` は通る。three.js 込みで 1 チャンクが 500kB を超える警告のみ）。
