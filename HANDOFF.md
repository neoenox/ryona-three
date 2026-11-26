# 引き継ぎプロンプト（Claude 向け）

以下をそのままコピーして使える形で書く。

---

## 作業対象

`C:\gemini-desktop\ryona-three-spike`（Git 管理下、HEAD `56f87ac`、作業ツリーに未コミット 0 件）

Unity 版（`C:\gemini-desktop\ryona-action\MioPrototype`）を three.js + TypeScript へ移植している。Unity 側は読むだけで、変更しない。

## 現状

- `npx tsc --noEmit` エラーなし
- `npx vitest run` **87 ファイル / 1313 テストすべて通過**
- `npm run dev` で起動する。**クエリなしでゲームモード**（`?demo` を付けると壁1場面のモーション確認モード）
- 操作: A/D 移動、J 弱、K 強、L 崩し、Space もがき、R 復帰、Esc 一時停止

## 直近のコミット

```
56f87ac M2: 顔の可視率を壁の4段へ集計する（Unity の定義どおり）
ee3d066 M2: HUD のハードコード 5 箇所を実値化する
51b34a4 docs: M4 第1回の結果を反映（jointProbe は既存、持ち込み中止）
0da4e4d M4 第1回: 実リグ相当の骨格で jointProbe の3条件を固定する
c8cad74 M1: CameraDirector.update を GameSession に結線し、顔可視率を毎フレーム記録する
```

## 必ず読むドキュメント（作業前に）

| ファイル | 内容 |
|---|---|
| `MILESTONES.md` | M0〜M5 のマイルストーンと到達条件。**「完了」と書かない方針** |
| `WORKING-METHODS.md` | 進め方。**共有ファイルは lead が一括**、撮影中は src/tests 凍結、1作業1コミット、粒度を小さく |
| `Verify/unported.md` | 未移植・未接続・未検証の一覧（A/B/C の3分類） |
| `Verify/compare-conditions.md` | Unity 基準との比較条件（解像度 960x540、PNG、フレーム対応） |
| `REPORT.md` | 移植の全記録（1,600 行超）。**古い「未」が残っている箇所がある** |
| `Verify/face-visibility.csv` | 顔可視率の実測（v3、Held のみ／Held 前／全体を分離） |
| `Verify/core-diff.md` | core の照合結果（**不一致 0 件**） |
| `Verify/logic-diff.md` | logic の照合結果（14 件の差、spike 側のバグは修正済み） |

## 直近の重要事実

### 1. 顔可視率の実測（verifier の最終計測）

Unity と同じく **`stage === 8`（Held）のフレームだけ**を数えた値。4200 フレーム（70 秒相当）、`gangActive` は frame 1358 で初めて立つ。

| 段 (RequiredRatio) | readable 率 | 判定 | turned | hidden |
|---|---|---|---|---|
| 拘束・膝 (0.75) | **0.8954** (488/545) | 達 | 0 | 57 (A:57) |
| 猶予 (0.75) | **0.9341** (170/182) | 達 | 0 | 12 (A:12) |
| 二人がかり (0.90) | **0.8860** (311/351) | **未達 −0.0140** | 40 | 0 |
| 3 人がかり (0.75) | **0.7567** (398/526) | 達（わずか） | 86 | 42 (A:21 C:24) |

- 4 段すべて `total > 0`
- Held 前（Grab〜Restrain）は 2596 フレームで readable 0.0258。**参考行に分離済み、集計に混ぜない**
- 失敗の原因が段で変わる: 拘束・膝と猶予は **hidden（遮蔽、blocker=A 拘束役）**、二人がかりと 3 人がかりは **turned（顔の向き 60° 超）**

### 2. 既に直したもの

- `CameraDirector.update()` の結線（死亡時の 1.25 引き / -0.85 見下ろしが動く）
- `gameMain.frame()` で `faceReading()` を毎フレーム `faceLog` に記録（`window.__game.faceLog`）
- HUD のハードコード 5 箇所を実値化（`wallSplitHits` / `wallPauseRemaining` / `isWallSequenceActive` / `mount` / `bellyPunch`）
- `src/game/faceRatio.ts`: Unity の段階判別式（`WallPinRuntimeTests.cs:1084-1087`）をそのまま移植
- pinball のバグ6件: `pinballActive` が戻らない / 挟み撃ち 2 発→4 発 / ラウンド 1.53→1.65 秒 / 命中待ち / StepIn 補間 / finishFallback ダメージ
- `src/rig/jointProbe.ts` に `buildJointSkeleton` / `measureJoints` が**既にある**と判明（wave 側から持ち込む必要なし）

### 3. 未解決の論点

- ~~二人がかりが 0.8860 対 0.90 で未達~~ → `7cc1774` で 1.0000（351/351）。原因は `wallSplitGuard` ではなく、`gameMain.ts` の `wallEntrantPosition` が Unity 空間へ変換されておらず、振り向きが ±42° に張り付いて拘束役の側を向いていたこと
- **3 人がかりは 0.7567（398/526）**。Unity の実測（`MioPrototype/Logs` の `[FaceVisible]` 6 回）が 74〜81% なので、Unity と同等の範囲。移植の差としての未達ではない。turned は顔パンの山と一致
- 顔パンの押し方向（`gameMain.ts` の `playFacePunch`）は **意図的に Unity と左右逆のまま**（ユーザー判断 2026-11-25）。Unity どおりにすると 3 人がかりの顔パンの山で後頭部が映る。差分は `Verify/qa/facepush-toU.patch`
- ~~`face` 場面で顔パンが 0 発~~ → `cfa41bb` で解消。`tools/scenarios.mjs` の `setupBackGrab` が拘束役以外を全員固定し、殴り役が選ばれなかった（Unity の `GrappleTestDriver` は固定しない）。乱数は未固定なので、M3 では `Verify/qa/capture-seeded.mjs` の固定が要る
- ~~`?nowallpin` が効かない~~ → `8a2d449` で解消（`GameSession` の world に `noWallPin` が無かった）。既存の `measure-phases-v2-lane-held.json` は実は壁の計測なので使わない
- 拘束・膝の hidden 57（遮蔽 A）は別問題

### 4. 顔可視率の回帰ゲート（`e426058`）

- `node tools/face-gate.mjs`（約 70 秒）: 4 段を実測し、`src/game/faceRatio.ts` の `FaceBaseline` から 0.005 を超えて下がれば終了コード 1。下限未達は表示のみ
- 起動直後から rAF を止め、VRM の骨が揃ってから進めるので、同じ HEAD なら毎回一致する（`measure-phases-v2.mjs` は開始が揺れる）
- 原因調べは `Verify/qa/probe-turned.mjs <名前> <query> <from> <to> [shots]`（ゲートと同じフレーム番号で、頭・カメラ・敵の画面位置を出す）

## 次にやるべきこと（推奨順）

1. **`measure-phases-v2.mjs` の数値を M2 のテストとして固定する**
   - 現状値 0.8954 / 0.9341 / 0.8860 / 0.7567 をテストに書く
   - ただし二人がかりは下限を下回るので、**「現状値より悪化したら落ちる」形の回帰テスト**にするか、下限を下げるかを判断する必要がある。安易に下限を下げない（測っていない段を達したとみなすことになる）
2. **M4: 二人がかりの turned 40 と 3 人がかりの turned 86 を直す**
   - rig-port の分析: `src/rig/wallHoldPoses.ts` の `solveWallAssist`（192-201）は既に対策済みだが、`wallSplitGuard`（95-103）が彼女の顔の高さ 1.00m＋前 0.56m＋横 0.30m へ空き手を構えにいくため、この構え手が顔の前に出る可能性
   - `wallSplitGuard:97` の高さ 1.00 を**1 点だけ**下げる／横へ逃がして再計測する（同時に複数触らない。効いたか切り分けられなくなる）
   - 再計測は `node Verify/qa/measure-phases-v2.mjs` 相当で、Held のみ・4200 フレーム
3. **M4 第2回** → 2026-11-26 実施。移植の差としての関節の差分は 0 件（詳細は MILESTONES.md の M4）。根拠: `tests/rig/jointScan.test.ts`（Unity の走査テストと同じ姿勢で逆方向 0）と、Unity の `[Pose]` ログとの位置の突き合わせ（差は Unity のログ後の変更で説明がつく）
4. **M3: 19 場面の撮影と compare.png** → 2026-11-26 に撮影（seed 12345、Unity と同じ実時間の長さ）。成果物は gitignore 対象のローカルのみ:
   - `Verify/preview/m3-seed12345-v4/<場面>-*/`（12d694f / c1d9c01 の後に撮り直した版。v3 は修正前）（f_*.png・capture.json・inventory.json（全場面 frozen=true）・compare.png・compare.json・motion_audit.json）
   - `Verify/compare.csv`（19 場面: spike / Unity の avg・peak・ratio、要因ラベル、メモ）。ラベルの元は `Verify/qa/m3-labels.json`
   - 再現: `bash Verify/qa/run-m3.sh <出力先>` → `node tools/compare.mjs <出力先>/*` → `node Verify/qa/make-compare-csv.mjs <出力先> Verify/qa/m3-labels.json`
   - spike の avg はほぼ全場面で Unity より低い。背景・敵が単純で、フレーム間の差が小さく出るため（全場面に共通の「背景」要因。ラベルには各場面で主な要因だけを書いた）
   - 見えた差（compare.png で確認）: 多くの場面で spike は敵の到着が 1.5〜4 秒遅い（wristlock / wristpull / wallsplit / belly 系）。motionseq は Unity の場面の切れ目がずれていて時刻では並べられない
   - facemount #1091 の「状態は馬乗りなのに立って抱えられている」は 2 つの不具合だった（どちらも修正済み）:
     - `12d694f`: 腹パン・顔パン連撃のトドメのダウンで背後拘束を解いていなかった（ダウン後も grappled=true。belly / face / bellybody も全フレームで同じ）
     - `c1d9c01`: 引き起こしの抽選を毎フレーム・候補全員に振っていたので、倒れた 1 フレーム後にほぼ必ず引き起こしになっていた（Unity は 0.75 秒後から 0.2 秒ごと、選んだ 1 体だけ）
     - 修正後: ankle と facemount はダウン → 馬乗りで Unity と同じ流れ。belly 系は 0.75 秒後の 1 回の抽選で引き起こし（seed 12345 の目）。顔可視率ゲートは変化なし（488 / 170 / 351 / 398）
   - haul / mount の撮影は `7798ef4` で Unity の GroundMountTestDriver と同じ手順にした（2 秒待ち → 正面 1.15m でダウン → 引き起こし／馬乗りの開始から撮る）。t=0 の状態と周りの敵 2〜3 体が Unity と揃った。残る差: 引き起こしが spike で 0.7〜1.5 秒速い。馬乗りのカメラは spike が真上寄りで顔が隠れがち
   - 要確認: mount の降りる段（mount7）でカメラが彼女から外れる区間が #324〜#330 の 7 コマ（`node Verify/qa/probe-face-scenario.mjs mountend mount 520`）
   - motionseq は場面ごとに並べた（`compare-scenes.png`、Unity の場面 k は #93 + 70(k−1) から）。始まりから 1.0 秒の段階は全場面で揃う
   - 「敵の到着が 1.5〜4 秒遅い」は撮影の始め方の差だった（Unity は手首の輪が付いた瞬間・挟み撃ちの開始から撮る）。`821ccb5` で揃えた後、wristpull は 11 秒間ほぼ同じ段階・時刻。残る差: wristlock は掴みが約 1.1 秒遅い（-wristlocktest が 2 秒で輪を付けるためと思われる、未確認）、pinball の挟み撃ちが止まっていたのは 3 つの移植ミス（`bb95480`: updateTest の dt=0 で StepIn が進まない／挟み撃ちの開始で finishPending を立てて 1 発目で倒す、`80430cc`: 挟み撃ちの間に残りの敵を固定し直していない）。修正後は 4 発 → 締め → ダウンで、配置も Unity と揃う。ダウンは spike 12.37 秒 / Unity 約 14.0 秒（Unity #278〜#286 の画で確認。以前の 15.3 秒は抜き出したコマの時刻の読み違い）。差 1.6 秒は、待ち時間の定数 8 つが一致・Unity にスロー無し・spike のヒットストップ 0.25 秒で、溜まり場所は Unity に時刻付きログが無く未特定（Unity を時刻付きで動かす必要がある）
   - 未: 並置は抜き出しで、全コマの見比べではない
   - `Verify/unported.md` の rig の A・B 項目は 2026-11-26 に再確認し、すべて実装済み・毎フレームの流れから呼ばれている（同ファイルに行番号を追記）
5. ~~game-port の M1 REPORT 修正文の残り~~ → `4f5128d` で 5 行（1283・1305・1320・1330・1352）に根拠付きの訂正を付けた。再マウント待ちと Haul の Finish は既に「直した」と書かれていた

## M5 の結果

- 2026-11-26 時点で、`RESIDUALS.md` の差はすべて「一致」「直した」「移植ミスではない」「判断済み」「未確定（Unity 側の記録が無い）」のどれかになった。未確定は pinball の 1.6 秒、馬乗りのカメラの見下ろし角、降りる段の 7 コマ。どれも spike のコードは Unity と照合済みで差は見つかっていない

`RESIDUALS.md` に、Unity 値 / spike 値 / 判定の表としてまとめた（2026-11-26）。haulprone の引き起こし後の隠れは `6efd439` で直した（間合いの上書き。readable 13% → 38%）。引き起こしの速さの差は、段の長さが Unity のログと一致し、寄る距離（誰が来るか）の差だった（移植ミスではない）。mountprone のカメラの往復（25 回）は、腕を避ける `backOffFromLens` によるもので Unity と同じ処理（揺れの大きさの比較は Unity のログが無く未確定）。

## 守るべきこと

- **「完了」と書かない**。到達条件は成果物と数値で示す
- 報告の型: 「やったこと / 根拠（ファイル:行 または 数値）/ 未達 / 次に必要なこと」
- 数値には**それを出したコマンドかスクリプト**を添える。再現できない数値は使わない
- 撮影の前後で `HEAD` と `git status --porcelain` を記録する
- `tests/game/gameSession.test.ts` などの共有ファイルを触る前に申告する
- 数値を鵜呑みにしない。このセッションで「原因の取り違え」「計測の絞り込み違いで見かけの未達」が何度も起きた。**実データで裏を取る**

## 実行環境の注意

- Playwright の chromium は `C:\Users\neoen\AppData\Local\ms-playwright\chromium-1255`（`chromium_headless_shell-1255` も可）。`npx playwright install` は不要
- `tools/capture.mjs` は `--seed` を持たない。乱数固定は `Verify/qa/capture-seeded.mjs`（`addInitScript` で `Math.random` を xorshift32 に差し替え）を使う。seed=12345 で PNG が 120/120 バイト一致した実績あり
- 開発サーバは `npm run dev`。すでに port 5175 で動いている場合がある
- Windows の `Get-Content | Set-Content` は改行が変わるので、復元するときは `git checkout` を使う

## ユーザーの指定（必ず守る）

- 応答は日本語
- 見た目・モーションの変更を報告するときは、実際に起動して撮った連番キャプチャのフレーム番号を出し、番号ごとに何が起きているかを並べる。撮っていない画を「こうなっている」と書かない。根拠は撮った画とログの数値
- 難解な課題で同じやり方を何度も失敗するなら、モデル切り替えを提案する
- エージェントチームのメンバーは、タスクごとに増減させる。使い終わったら片付ける
- カメラは「彼女（プレイヤー）の顔が映る」ことを既定の要件にする。顔が切れる・隠れる画は演出として成立していないものとして扱う
