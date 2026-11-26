# Unity 基準との比較条件（spike 側）

このファイルは、spike（`?game`）で撮った PNG 連番を Unity 版の基準画像
（`ryona-action/Verify/baseline/manifest.json` の 19 場面）と並べるための条件を固定する。
比較のたびに条件が変わると、差が演出の差なのか撮り方の差なのか分からなくなるため、
解像度・形式・時間軸・フレーム番号の対応をここに書く。

- 対象: `C:\gemini-desktop\ryona-three-spike`（HEAD `8941b58`）
- Unity 基準: `C:\gemini-desktop\ryona-action\MioPrototype\Verify\preview\<場面>-<日時>/f_*.png`
  （`ryona-action/Verify/baseline/manifest.json` に 19 場面ぶん保全済み）
- 撮影ツール: `tools/capture.mjs`（対応表は `tools/scenarios.mjs`）
- 差分ツール: `tools/motion_audit.mjs`（Unity 版 `MioPrototype/tools/motion_audit.py` と同じ定義）

## 1. 出力の契約

| 項目 | 値 |
|---|---|
| 解像度 | **960 x 540**（Unity 基準と同じ。16:9） |
| 形式 | **PNG**（8bit、非インタレース。RGB または RGBA） |
| 保存先 | `Verify/preview/<場面>-<YYYYMMDD-HHmmss>/` |
| ファイル名 | `f_00.png`, `f_01.png`, ...（2 桁。100 枚以上は `f_100.png` のように 3 桁） |
| 付随ファイル | `capture.json`（各コマのゲーム内時刻 `t`・拘束段階・ダウン・馬乗り・引き起こし・HP） |
| git | `Verify/` は `.gitignore` 済み。撮った画はコミットしない |

`Verify/qa/` の既存ファイルは追跡済みのまま（`.gitignore` の `Verify/` は新規ファイルだけを無視する）。

## 2. 画像の向き・HUD

- spike の canvas は CSS で `transform: scaleX(-1)` されている（three.js の右手系で +X が画面左になるのを、
  Unity と同じ「+X が右」に戻すため）。`page.screenshot` は CSS 適用後の画を撮るので、**出力 PNG は Unity と同じ向き**。
- spike の HUD（`#hud`）は、2026-11-26 に `index.html` で z-index: 4 を付けて写るようになった（それまでは canvas の下に隠れていた。`m3-seed12345-v4` の撮影は写っていない版）。
  Unity の `f_*.png` は左上にデバッグ表示（モーション確認メニュー）を含む。
  そのため **画面左上の文字は比較対象外**とし、モーション監査では画像全体の平均差だけを見る
  （静止した UI はフレーム間差分にほぼ寄与しない）。
- spike の背景は無地の壁・床、敵はプリミティブ。Unity はビル・空・影付きの床。
  背景・ライティング・ポスト処理の差は「演出の差」ではなく「描画基盤の差」として扱い、motion_audit の数値だけで
  良し悪しを決めない（数値は「飛び」の候補を絞るのに使う）。

## 3. 時間軸とフレーム番号の対応

### spike 側

- ページの最初のスクリプトより前に `window.__manualFrames = true` を入れ、`requestAnimationFrame` による
  実時間進行を止める（`src/gameMain.ts` の検証用の口）。
- 1 コマ = `window.__game.step(1 / 60)`。描画も同じ呼び出しの中で行う。
- `REPORT.md` にある `spike.paused = true; spike.restart(); spike.advance(6.2)` は **`?game` ではない**
  壁の場面（`src/main.ts`）の API。`?game`（`src/gameMain.ts`）は `window.__game.step(dt)` と
  `window.__manualFrames` を使う。撮影ツールは後者を使っている。
- したがって **spike の 1 フレーム = 1/60 秒（60fps 固定）**。
- ページ読み込み直後に `frame()` が 1 回だけ走る（`manualDt` が無いときは最大 1/20 秒）。
  そのため最初の保存フレームの `t` は 0 ではなく約 0.017 秒。**正確な時刻は `capture.json` の `t` を正とする**。
- ヒットストップは `step()` → `frame()` の中の `HitStop` / `timeHost.timeScale` を通るので、Unity と同じく
  ゲーム内時間が止まる（`session.now` が進まないコマがある）。

### Unity 側

`MioPrototype/tools/preview.py` の `SCENARIOS` が決めている撮影間隔。

| 場面群 | Unity の撮影間隔 | Unity の既定フレーム数（manifest） |
|---|---|---|
| pinball | 0.05 秒 | 307（要求 320） |
| wristlock / wristpull / wristpullcounter | 0.05 秒 | 140 / 220 / 100 |
| wallpin / frontpin / wallsplit | 0.05 秒 | 200 / 140 / 360 |
| belly / face / bellybody / facemount | 0.05 秒 | 194 / 195 / 193 / 246 |
| bearhug / ankle / haul / haulprone / mount / mountprone | 0.05 秒 | 82 / 90 / 100 / 100 / 110 / 110 |
| overhead | 0.05 秒 | （manifest には無い。preview.py は 120） |
| idle | **0.5 秒** | 240（2 分） |
| motionseq | 0.05 秒（3.5 秒 × 10 場面） | 692 |

### 対応式

spike の保存フレーム `f_n` のゲーム内時刻は、今回の撮影では **`capture.json` の `t = (n + 1) / 60` 秒**
（最初の 1 コマが 0.017 秒。ページ読み込み直後の `frame()` 1 回ぶん）。Unity の `f_m` を
`t = m × 間隔` とみなすと、対応は次のようになる。

| Unity の間隔 | 厳密な対応（`t` 基準） | 覚え方（`f_0` を原点とみなす近似） |
|---|---|---|
| 0.05 秒（ほとんどの場面） | `(n + 1) / 60 = m / 20` → **`n = 3m - 1`**。spike の `f_2`, `f_5`, `f_8`, ... が Unity の `f_1`, `f_2`, `f_3`, ... に対応（`m=0` は spike の `f_0` が最も近い） | `spike の f_(3m) ↔ Unity の f_m`（最大 1/60 秒ずれる） |
| 0.5 秒（idle） | `(n + 1) / 60 = m / 2` → **`n = 30m - 1`**。spike の `f_29`, `f_59`, ... が Unity の `f_1`, `f_2`, ... に対応 | `spike の f_(30m) ↔ Unity の f_m` |
| motionseq（0.05 秒） | 場面 `i`（1〜10）の保存フレーム `k` は `t = (3k + 1) / 60`。Unity の `t = k / 20` とは 1/60 秒ずれるので、`capture.json` の `t` で最も近いコマを選ぶ | 場面 `i` の保存 `k` ↔ Unity の `(i-1) * 70 + k` |

- **正確に並べるときは `capture.json` の `t` を使う**。上の「覚え方」は 1 フレーム（16.7ms）以内の近似。
- Unity の `f_000` を撮影開始（t=0）とみなす。Unity 側の実時間撮影は開始時刻が保証されないので、
  厳密な時刻合わせは `capture.json` の `t` と段階で行う。
- spike の保存が全コマ（`every=1`）のときは、上記のフレームを選んで並べる。
- motionseq だけは capture.mjs が 3 コマ（0.05 秒）ごとに保存するので、保存フレームがそのまま Unity の
  0.05 秒コマに対応する（1 場面 70 枚 × 10 = 700 枚。Unity は 692 枚）。
- **間隔の違う場面同士（例: idle の 0.5 秒コマと pinball の 0.05 秒コマ）を同じ番号で比べない。**
- Unity の実時間撮影はヒットストップ・スローを含むため、同じ「段階」でも経過秒は一致しない。
  比較は「フレーム番号」ではなく **`capture.json` の `t` と段階（stage / mount / haul）で対応付ける**のが基本。

## 4. 場面の対応表（Unity 19 キー + overhead）

`tools/scenarios.mjs` の内容を要約する。`query` は spike の URL、`setup` は `window.__game.session` に対する
初期状態の作り方（`src/**` は変更しない）。

| Unity の場面 | Unity の起動オプション | spike の query / setup | spike の既定フレーム |
|---|---|---|---|
| motionseq | `-motionseq=1..10 -motionseqinterval=3.5` | 10 場面を別ページで 3.5 秒ずつ（下記） | 700（0.05 秒ごと） |
| wristlock | `-wristlocktest` | `?game&wristlocktest`（同名フラグ） | 300 |
| pinball | `-pinballtest` | `?game&pinballtest`（同名フラグ） | 480 |
| wristpull | `-wristlocktest -wristpulltest` | `?game&wristlocktest&wristpulltest` | 300 |
| wristpullcounter | `-wristlocktest -wristpulltest -wristpullcounter` | `?game&wristlocktest&wristpulltest&wristpullcounter` | 300 |
| wallpin | `-grappletest -wallpintest` | `?game` + `enemy.forceStartPin(true)` | 360 |
| frontpin | `-grappletest -pintest -nowallpin` | `?game` + `enemy.forceStartPin(false)` | 300 |
| bearhug | `-motionseq=5` | `?game` + `enemy.forceStartBearHug()` | 180 |
| wallsplit | `-grappletest -wallpintest -splitcamlog` | `?game` + `enemy.forceStartPin(true)` のまま進める | 420 |
| belly | `-grappletest` | `?game` + `enemy.forceStartBackGrab(Back)` + `facePunchChance=0` | 360 |
| face | `-grappletest -heldpunchface=1` | `?game` + 背後拘束 + `facePunchChance=1` | 360 |
| facemount | `-grappletest -heldpunchface=1 -nohaul -mountlog` | `?game` + 背後拘束（顔パン） | 480 |
| bellybody | `-grappletest -heldpunchface=0` | `?game` + 背後拘束 + `facePunchChance=0` | 360 |
| ankle | `-grappletest -anklegrabtest` | `?game` + `enemy.forceStartBackGrab(AnkleGrab)` | 240 |
| haul | `-haultest` | `?game` + `forceDown(仰向け)` + `haul.shouldHaul=true` + `mount.update` 停止 | 420 |
| haulprone | `-haultest -mountprone` | `?game` + `forceDown(うつ伏せ)` + 同上 | 420 |
| mount | `-mountlog` | `?game` + `forceDown(仰向け)` + `haul.shouldHaul=false` | 420 |
| mountprone | `-mountprone -mountlog` | `?game` + `forceDown(うつ伏せ)` + `haul.shouldHaul=false` | 420 |
| idle | （なし） | `?game`（入力なし） | 240（4 秒） |
| overhead | `-grappletest -overheadtest`（19 キー外） | `?game` + `enemy.forceStartPin(true)` | 360 |

- **同名フラグがある場面**（wristlock / pinball / wristpull / wristpullcounter）は Unity と同じ入口を使う。
- **spike に無いフラグ**（`-grappletest` / `-pintest` / `-haultest` / `-mountprone` / `-overheadtest`）は、
  `__game.session` の公開 API で段階の入口へ直接置く。自然にその場面になるのを待つ撮り方ではないので、
  **「AI が選ぶまでの間合い・順序」は Unity と違う**。姿勢・カメラ・段階の比較には使えるが、
  「その場面に入るまでの時間」の比較には使わない。
- `?nowallpin` は Unity の `-nowallpin` と同名。`8a2d449` で `GameSession` の `world.noWallPin` に渡るようになった
  （`forceStartPin(false)` は壁を経由しないので、frontpin の撮影には不要）。
- （2026-11-26 追記）setup はほかの敵を固定しない（Unity の `GrappleTestDriver` も固定しない）。`-grappletest` に当たる
  場面は、拘束の前に保存しない 90 コマ（Unity の最初の指示までの 1.5 秒）を進める。idle は死亡 2 秒後に自動復帰する
  （Unity の `IdleCaptureDriver`）。facemount は `-nohaul` に当たる `noHaul` を使う。

### motionseq の構成

Unity の `-motionseq=1..10` は `MotionShortcut.cs` の Entries 1〜10:

| id | Unity の表示 | spike で使う場面 |
|---|---|---|
| 1 | 羽交い締め → 腹パン連撃 | belly |
| 2 | 羽交い締め → 顔パン連撃 | face |
| 3 | 正面拘束（膝蹴り） | frontpin |
| 4 | 壁押さえつけ（膝→2人→3人） | wallpin |
| 5 | ベアハッグ（正面抱え締め） | bearhug |
| 6 | 足取り（足首掴み→転倒） | ankle |
| 7 | 引き起こし（仰向け→羽交い締め） | haul |
| 8 | 引き起こし（うつ伏せ→正面拘束） | haulprone |
| 9 | マウントパンチ（仰向け） | mount |
| 10 | マウント（うつ伏せ寝返り→殴り） | mountprone |

- Unity は 1 つのセッションで 3.5 秒ずつ切り替える。spike は **場面ごとに新しいページ**を開いて
  3.5 秒（210 コマ）進め、3 コマ（0.05 秒）ごとに 1 枚残す（合計 700 枚）。
- したがって「場面の切れ目」は Unity の連続した 1 本とは違う。**各場面の中のコマ対応だけを見る**。
- （2026-11-26 追記）Unity の連番（`motionseq-20261125-001954`）は先頭約 3 秒が読み込み中で、場面 k は **#93 + 70 × (k − 1)** から始まる
  （#93 / #163 のフレーム差と、#233 frontpin・#303 wallpin・#443 足取り・#513 引き起こし・#653 馬乗りの始まりの画で確認）。
  `tools/compare.mjs` は motionseq のとき `compare-scenes.png` に、各場面の始まりから 1.0 秒・2.75 秒を spike と Unity で並べる。
- 各場面の開始時の状態は「その場面の入口に置いた状態」で、Unity の `MotionShortcut` が
  `PrepareCleanState()` で作る状態（敵を後ろへ下げる・GodMode など）とは完全には同じではない。

## 5. 撮影条件（固定するもの・固定しないもの）

固定する:

- 解像度 960x540、deviceScaleFactor 1、PNG。
- 1 コマ 1/60 秒の固定ステップ。実時間の rAF は止める。
- 入力は使わない（場面づくりのための `__game.session` 操作だけ）。
- カメラはゲームの `ThirdPersonCamera` / `CameraDirector` の出力をそのまま使う（手動で `setCamera` しない）。
  視野角は Unity と同じ 40（`src/gameMain.ts` の `FOV`）。
- ヒットストップは `step()` 経由で入る（Unity と同じくゲーム内時間が止まる）。
- 撮影は `page.screenshot` のクリップ（0,0,960,540）。CSS の左右反転を含む。

固定しない（比較時に考慮する）:

- **乱数**: 既定では固定しない。`capture.mjs --seed N` で `Math.random` を xorshift32 に固定できる（2026-11-26 追加）。
  seed 12345 で 2 回撮ると、pinball / wristlock / wristpull / wristpullcounter の全フレームで状態（拘束・段階・ダウン・
  馬乗り・引き起こし・HP）が一致した。PNG は wristpullcounter が 300/300 一致、pinball は 827/921。画素だけ違うのは、
  カメラシェイクが実時間（`gameMain.ts` の `shake.apply(camera, now, raw)`、`now = performance.now()`）を使うため。
- **時刻の合わせ方**（2026-11-26 訂正）: `capture.json` の `t` はゲーム内時刻でヒットストップ中は止まる。Unity の連番は
  実時間なので、並置は spike の保存番号の実時間（`(k × every + 1) / 60`）で合わせる（`tools/compare.mjs`）。
  Unity の連番には欠番がある場面（bellybody / motionseq / bearhug / belly / facemount）があり、番号を時刻のマス目とみなす。
  Unity の motionseq / bearhug / idle は先頭に「読み込み中」のコマを含む。
- **ページ読み込み直後の 1 フレーム**: `frame()` が 1 回走る（最大 1/20 秒）。`capture.json` の `t` を正とする。
- **描画**: spike は WebGL の three.js、Unity は URP。ライティング・影・ポスト処理・背景・敵モデルが違う。
  画素の完全一致は最初から期待しない。
- **HUD**: spike も Unity も左上に出る（spike は 2026-11-26 から）。表示内容が違うので比較対象外。
- **Unity の撮影時刻**: Unity は実時間で撮るため、ヒットストップ・スロー・フレーム落ちを含む。
  経過秒を直接比べず、段階の移り変わりで対応付ける。

## 6. motion_audit の定義（Unity 版と同じ）

`tools/motion_audit.mjs` は `MioPrototype/tools/motion_audit.py` と同じ定義で計算する。

1. 各 PNG をグレースケールにする（`L = (R*299 + G*587 + B*114) / 1000`。Pillow の `convert("L")` と同じ係数）。
2. 160x90 へ BILINEAR で縮小する。Pillow の BILINEAR は三角形フィルタで、縮小時は支持幅を縮小率ぶん広げる
   （アンチエイリアス付き）。この実装も同じ係数の作り方をする。
3. 直前フレームとの画素ごとの絶対差の平均を `avg`、最大を `peak`、`peak / avg` を `ratio` とする。
4. `--threshold N` は `ratio >= N` で終了コード 1。`--compare` は 2 つの最大倍率を比べ、悪化なら 1。
5. `--strip START END` はその区間を 4 列のコンタクトシートにする（ラベルは `#番号`）。

### 定義の検証（Unity の基準画像で）

Unity の `pinball-20261125-002122`（307 フレーム、manifest の記録: avg 10.759 / peak 38.392 / ratio 3.57）を
この Node 実装で測った:

| 指標 | manifest（Unity の Python） | tools/motion_audit.mjs | 差 |
|---|---:|---:|---:|
| avg | 10.759 | 10.79 | +0.03 |
| peak | 38.392 | 38.42 | +0.03 |
| ratio | 3.57 | 3.6 | +0.03 |

丸めの差だけで、同じ定義として扱える。上位のフレーム（#44→#45、#129→#130、#155→#156、#218→#219、
#244→#245）も一致する。

## 7. 再現コマンド

```powershell
cd C:\gemini-desktop\ryona-three-spike

# 撮る（既定フレーム数。--frames で上書き）
node tools/capture.mjs pinball
node tools/capture.mjs haulprone
node tools/capture.mjs mountprone
node tools/capture.mjs bearhug
node tools/capture.mjs overhead
node tools/capture.mjs idle
node tools/capture.mjs motionseq

# 短く試す
node tools/capture.mjs bearhug --frames 120

# 場面一覧
node tools/capture.mjs --list

# 動きの監査
node tools/motion_audit.mjs Verify/preview/<場面>-<日時>
node tools/motion_audit.mjs Verify/preview/<場面>-<日時> --threshold 5
node tools/motion_audit.mjs --compare <変更前> <変更後>
node tools/motion_audit.mjs Verify/preview/<場面>-<日時> --strip 110 117 -o seq.png
node tools/motion_audit.mjs --list
```

## 8. 既知の差・残課題

- **pinball**: spike は開始 2.0 秒で配置、7.7 秒でダウン。Unity の撮影は約 14〜16 秒。Unity は実時間で
  ヒットストップを含むため、同じ段階でも経過秒が違う。並べるときは段階で対応付ける。
- **bearhug**: Unity の基準は `-motionseq=5` の寄りの別カメラ。spike は実プレイのカメラなので画角が違う。
  姿勢のコマ比較はできるが、カメラの比較にはならない。
- **haulprone / mountprone**: 段階の入口は合わせられるが、AI の寄り方・カメラの再選択は乱数を含む。
  Unity の sheet と 1 コマずつ対応させるには、`capture.json` の段階を見ながら手で対応を取る必要がある。
- **motionseq**: 10 場面を別ページで撮った連結。Unity の 1 本の連続撮影ではない。
  場面の切れ目（3.5 秒ごと）の前後は比較しない。
- **idle**: spike は 4 秒（240 コマ）だけ。Unity は 2 分（240 コマ × 0.5 秒）。敵が右端から入ってくる
  最初の 4 秒しか撮れていない。長く撮るなら `--frames 2400`（40 秒）などにする。
- **HUD**: spike の HUD は canvas の下に隠れて写らない。Unity の左上のデバッグ表示は比較対象外。
  そのため、**同じ画素を直接引き算する比較（Pillow の ImageChops など）はまだできない**。
  今回固定したのは motion_audit（フレーム間差分）の条件まで。直接差分をするなら、Unity の左上の
  デバッグ表示をマスクするか、spike に同じ位置の HUD を足す必要がある。
- **背景・敵モデル**: spike は無地の壁・床とプリミティブ。Unity はビル・空・ロボット。画素差の主因はここ。
- **乱数**: 固定していない。同じコマ番号でも段階がずれることがある。
- **Unity 19 キーに overhead が無い**: manifest は 19 キー（overhead を含まない）。spike 側は
  `preview.py` の `-overheadtest` に合わせて overhead も撮れるようにしてある。

## 9. 初回撮影の結果（2026-11-25、条件を固定したあとの実測）

`node tools/motion_audit.mjs` の値（160x90・BILINEAR・直前フレームとの平均輝度差）。Unity の値は
`Verify/baseline/manifest.json` の `motion_audit`（無い場面は同じ日時の Unity 撮影をこのツールで測った）。

| 場面 | spike フレーム | avg | peak | ratio | Unity の avg / peak / ratio | 高い値の解釈（strip で確認） |
|---|---:|---:|---:|---:|---|---|
| pinball | 480 | 4.35 | 36.24 | **8.3** | 10.76 / 38.39 / 3.57 | 被弾の赤フラッシュ（#143-145、#412-413）とカメラの寄り・揺れ（#120-123、#395-396）。キャラのワープではない |
| haulprone | 420 | 1.74 | 33.74 | **19.4** | 7.70 / 28.52 / 3.71 | 引き起こし完了後（#333 で正面拘束へ）の寄りが速く、#343-349 で敵の背中が画面を埋める。カメラの寄り/カットの差。**要確認** |
| mountprone | 420 | 4.53 | 33.36 | **7.4** | 10.44 / 35.50 / 3.40 | #296-297 でトップダウンの寄りから横の引きへカメラが切り替わる（既知の「寄りと引きの往復」）。被弾の赤フラッシュも混ざる |
| bearhug | 180 | 0.33 | 6.40 | **19.7** | 3.78 / 35.30 / 9.33 | 絶対差は小さい（ほぼ静止の保持）。#171-177 で右端の敵がフェードインする程度。ratio は avg が小さいために大きく出ている |
| overhead | 360 | 1.50 | 17.41 | **11.6** | 6.46 / 24.17 / 3.7（`overhead-20261125-141724`） | 壁カメラの移動と被弾の赤フラッシュ（#314-319）。#358-359 は撮影末尾 |
| idle | 240 | 1.55 | 8.38 | **5.4** | 22.86 / 69.16 / 3.0（`idle-20261125-002721`） | 間隔が違う（spike 1/60 秒、Unity 0.5 秒）ので ratio は比較しない。spike は #132 で最初の掴みが始まる |
| motionseq | 700 | 2.78 | 36.21 | **13.0** | 7.54 / 50.14 / 6.7 | #594-615 のマウントカメラの切り替えと、#630（motion 9→10 の場面境界）。場面の切れ目は比較しない |

- **カメラのカットは値が大きく出る**（Unity 版の注意書きと同じ）。`#` の前後を `--strip` で開き、
  キャラのワープかカメラのカットかを見分けてから判断する。
- pinball / mountprone / overhead / motionseq の山は、いまのところ**意図的なカメラ移動・赤フラッシュ**として説明できる。
- haulprone の 19.4 倍だけは、カメラの寄りとしても大きい。既知の「引き起こし後の押さえつけで彼女が寄りかかり、
  顔が読めない（約 35%）」と関係している可能性がある。**次の比較で最優先に見る場面**。
- bearhug の 19.7 倍は、avg 0.33 とほぼ静止のため ratio が膨らんだもの。絶対差（peak 6.40）は Unity（35.30）より小さい。
  「bearhug が Unity より悪い」と読まないこと。

