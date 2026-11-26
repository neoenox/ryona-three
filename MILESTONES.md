# マイルストーン（2026-11-25 チーム会議で確定）

対象: `C:\gemini-desktop\ryona-three-spike`（HEAD `f8cbe70`）
現状: 84 ファイル / 1297 テスト通過、`tsc --noEmit` エラーなし、`?game` で起動・操作確認済み。

「完了」という言葉は使わない。各マイルストーンの到達は、残る成果物と数値で確認する。
根拠一覧: `Verify/unported.md`。

方針:

- 公式ラインは spike。`ryona-action` 側の wave 作業（254 テスト）は試作として残す。
- 各マイルストーンで触るディレクトリを分け、並行できるようにする。
- 到達判定は「テストが通った」だけにせず、画像・CSV・ログの存在を条件に含める。

---

## M0: 数値の読み方を固定する

**担当**: verifier
**到達条件**:
- `Verify/qa/strip-haulprone-333-349.png` と `Verify/qa/strip-bearhug-171-177.png` が残る
- 2 枚について「カメラカット / 被弾フラッシュ / ポーズの差」のどれかを 1 行で分類した `Verify/qa/reading-notes.md` がある
- 乱数シードを固定し、同じ場面を 2 回撮って `capture.json` の先頭 stage が一致する証跡がある
- bearhug の ratio 19.7 倍を「悪化」と読まない理由が reading-notes.md に書かれている（平均 0.33 が背景差で下がっているため）

**理由**: 前回「完了」や「原因」の訂正があった。数値の読み方を固定しないまま 19 枚の compare.png を作ると、同じ誤読を 19 回繰り返す。2 場面の strip を開くだけで済む。

---

## M1: 記録と結線を直す

**担当**: game-port（REPORT の修正文を lead へ渡す）、visual-port（CameraDirector の結線）、lead（REPORT.md の更新）
**到達条件**:
- `Verify/unported.md` の「REPORT の古い『未』」4 項目（KeepHeadsApart / GrabHand / PullAnchor、OverheadHoldPose / WallAssistPose、MountAttack.End の再マウント待ち、GroundHaulUp.Finish）が、ファイル:行番号付きで現状に修正されている
- `CameraDirector.update(unscaledDt)` が `gameSession` の毎フレームから呼ばれ、死亡時に `deathFramingActive=true` と `pushDistance(1.25)` / `pushPivot(-0.85)` が入るテストが通る
- 生ボーンを「やらない」と決めるなら REPORT の最終状態に明記。やるなら M4 に回す

**理由**: 古い「未」が残ると「直った項目を未として扱う」誤りが再発する。CameraDirector の結線は 1 行 + テストで、死亡演出だけが例外になる状態を解消できる。両方とも小さく、M0 と並行できる。

---

## M2: HUD と自動ゲート

**担当**: game-port（HUD 配線・判定ロジック）、visual-port（faceReading の自動ログ）
**到達条件**:
- `gameSession.ts:732-736` のハードコード（`wallSplitHits:0` / `wallPauseRemaining:0` / `isWallSequenceActive:false` / `mount:null` / `bellyPunch:null`）が実値を返す
- 実プレイで二人がかり 6 発のカウントが HUD に出る
- `faceReading()` が `gameMain.ts` の frame() から毎フレーム呼ばれ、壁拘束 4 段階の RequiredRatio `[0.75, 0.75, 0.90, 0.75]` をテストで固定
- 3 段の readable が現状の実測（拘束・膝 83〜89% / 二人がかり 100% / 三人がかり 77〜79%）を外れたらテストが落ちる

**理由**: M1 で数値が信用できるようになったら、それを自動で監視する。HUD の欠落は実プレイの確認を妨げるので先に直す。

---

## M3: 19 場面の撮影と並置

**担当**: verifier
**到達条件**:
- `Verify/preview` に 19 場面ぶんの `f_*.png` と `capture.json`（既存 7 ＋ 新規 12）がある
- 各ディレクトリにフレーム数と末尾 t を書いた `inventory.json` がある
- `compare.png` が 19 枚（19 場面 × 1）
- `Verify/compare.csv` に列「場面 / spike avg,peak,ratio / Unity avg,peak,ratio / 要因ラベル（背景 / カメラ / 段階 / 乱数）」が埋まる
- 乱数固定の証跡（seed 値と 2 回撮影の capture.json 先頭 stage 一致）が残る

**理由**: 比較材料を揃える。M0 で読み方を決めているので、並置した結果を誤読しない。未撮影 12 場面: wristlock / wristpull / wristpullcounter / wallpin / frontpin / wallsplit / belly / face / facemount / ankle / haul / mount。

---

## M4: 姿勢と見た目の照合

**担当**: rig-port（姿勢の角度照合、ベース姿勢、拘束・打撃の姿勢）、visual-port（pinball カメラ・bearhug 残差）、lead（見た目の判断）
**到達条件**:
- **第1回で達成**（`0da4e4d`）: spike の `src/rig/jointProbe.ts` に `buildJointSkeleton` / `measureJoints` が既に実装済みで、外部からの持ち込みは不要だった。wave 側 `src/rig/**` の持ち込みは中止
  - `tests/rig/liveRigJointSkeleton.test.ts` で、実モデル T ポーズ（`tests/fixtures/mio-humanoid.json`）から作った `ProceduralRig` に対して3条件（骨揃い / hasRestRotations / 蝶番軸）がすべて true、肘左右・膝左右の蝶番軸が非ゼロ・単位長、`measureJoints` が 16 件以上を返すことを固定
  - spike は `src/gameMain.ts:337` で `v.humanoid.getNormalizedBoneNode(...)` を使っており**正規化ボーン**（生ボーン `J_Bip_*` ではない）。真の生ボーン姿勢が必要になった場合は別作業として切り出す
- **第2回以降**: 実リグ由来の骨格で測れた各関節角度を Unity の実測レンジと突き合わせ、差分がある関節だけをリスト化する（修正はまだしない）
  - **2026-11-26 実施**: 「Unity の実測レンジ」は数値として残っていない（Unity のログは逸脱だけ、走査テストは逆方向の有無だけを見る）。Unity 側のテストを書き換えて測るのは禁止なので、次の 2 つで突き合わせた
    - Unity の走査テスト（`JointRomRuntimeTests.cs:343-490`、全ポーズで逆方向の折れ 0）と同じ姿勢・刻みを、実リグに当てる → `tests/rig/jointScan.test.ts`。257 姿勢・4626 読み取りで**逆方向 0・曲げすぎ 0**。可動域の定義は core と同一（`Verify/core-diff.md`）。群ごとの範囲は `node Verify/qa/joint-scan.mjs`
    - Unity の Editor シートの `[Pose]` 行（`Logs/sheet-atk.log` / `sheet-down.log`、2026-11-17）と同じ条件で骨の位置を出す → Idle・攻撃の t=0・足はすべて小数第 3 位まで一致。差は攻撃の打ち込み〜戻り（腰 −0.008〜−0.020m、右手 +0.068〜+0.090m 前）と Down の右手（+0.095〜+0.174m 高い）だけ
    - その 2 か所は、ログの後に Unity が変えた値（PoseAttack の踏み込み 0.13・前傾 12・戻り SmoothStep(0.15)、PoseDown の右腕 (0.10, 0.06, 0.24)）を spike がすでに持っているため（`characterAnimator.ts:1504, 1738, 1750, 1778-1780`）。**移植の差としての関節の差分は 0 件**
    - 未: 今の Unity の値での位置の突き合わせ（Unity を動かす必要がある）。掴まれ・拘束系の姿勢（相手の腕が要る）は走査の対象外
- Idle / Walk / Guard / Down / GetUp の角度が Unity の実測レンジ内
- belly / face / wallpin の compare.png で上体の折れと手首・足元の形が Unity と同等
- 顔可視率が三人がかり 75% 以上・拘束・膝 84% 以上を維持

**理由**: 正規化ボーンのままだと、角度の設定値が合っていても実リグの Rest 回転と蝶番軸が違い、どのポーズを直しても角度が合わない。M3 の compare.png が揃ってから、差分の見えた箇所に絞って手を入れる。

---

## M5: 残差の確定

> **2026-11-26 実施**: `RESIDUALS.md` にまとめた。顔可視率 4 段は再計算との差 0.00（±1% 以内）で、二人がかり・3 人がかりは Unity の範囲内、拘束・膝と猶予は spike の方が読める差。C 項目 4 件は Unity 値 / spike 値 / 判定を確定（haulprone 13%・mountprone のカメラ 25 回往復は要対応の差、pinball は進行一致・時間 1.6 秒の差、顔パン 57/37 は差として残す）。pinball の所要時間は「直接比較不可」を取り下げ、差として残す

**担当**: game-port（pinball・引き渡しの再計算）、verifier（顔可視率 CSV 保全と再計算）、lead（判断）
**到達条件**:
- `Verify/face-visibility.csv` に列「場面 / 段階 / Unity% / spike% / 根拠フレーム / 再計算値」が入り、再計算との差が ±1% 以内
- `Verify/unported.md` の C 項目 4 件（haulprone 35%、mountprone カメラ往復、pinball 時間・後ろの敵・カメラ、顔パン readable 37/57）に「Unity 値 / spike 値 / 判定（一致・差・未検証）」の 3 列が埋まる
- 直さないものは「差として残す」理由が CSV と要約に添付されている
- pinball の所要時間は「Unity 約 14 秒・spike 5.6 秒。ヒットストップの扱いが違い直接比較不可」と明記して良いかを lead が决定する

**理由**: 原因特定に Unity 側の追加測定が要るものが含まれ、外部依存があるので最後に置く。

---

## 会議で出た判断事項

- REPORT.md に古い「未」が残る 4 項目 → M1 で lead が更新する
- 生ボーン接続をやらない選択肢 → 認める。M4 の到達条件に明記済み
- pinball の所要時間は比較不可の可能性 → M5 で lead が判断する
- 見た目（背景・ライティング・敵形状・HUD）の統一は、M3 の compare.png で差を確定してから別途スコープを切る。現状は motion_audit の平均が背景差で下がっているため、数値だけで良し悪しを決めない
