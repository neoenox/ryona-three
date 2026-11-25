# 進め方（2026-11-25 チーム会議で確定）

対象: `C:\gemini-desktop\ryona-three-spike`
マイルストーン: `MILESTONES.md`
未移植一覧: `Verify/unported.md`

## 会議で一致したこと

1. **共有ファイルは触らない分担にする**。`src/game/gameSession.ts` / `src/gameMain.ts` / `tests/game/**` は複数の担当が触りたくなるため、**lead が一括で入れる**。各担当は自分のディレクトリに閉じた作業だけを行う。
2. **撮影中は `src/**` と `tests/**` を凍結する**（verifier の指摘）。撮影の前後で `HEAD` と `git status --porcelain` を `inventory.json` に記録し、途中で書き込みがあればその撮影は破棄して撮り直す。ヘッダ記録だけでは「撮影の途中で未コミット変更が入る」ケースを検出できないため、凍結を明示的なルールにする。
3. **1 作業 = 1 コミット**。エージェントはコミットしない。lead が `npx tsc --noEmit` と `npx vitest run` を通してからコミットする。
4. **作業の粒度を小さく刻む**（rig-port の提案）。1 回の作業は「1 ファイル」または「1 テスト追加」程度。時間切れで全損するのを避ける。
5. **失敗したら部分成果を残して報告する**。完璧を目指して長時間走らせない。
6. **報告の型を固定する**: 「やったこと / 根拠（ファイル:行 または 数値）/ 未達 / 次に必要なこと」。**「完了」とは書かない**。
7. **QA はマイルストーンごとに回す**（test-player の指摘）。コミットごとでは多すぎ、1 日 1 回では不具合を長く抱える。レポートには必ず `HEAD` のハッシュを添える。

## 担当ごとの書き込み範囲

| 担当 | 書いてよい範囲 | 触らない範囲 |
|---|---|---|
| game-port | `src/core/**`、`src/game/**`（feel 以外）、`tests/core/**`、`tests/game/**`（feel 以外） | `src/game/feel/**`、`src/gameMain.ts` |
| rig-port | `src/rig/**`、`tests/rig/**` | `src/game/**`、`src/core/**` |
| visual-port | `src/game/feel/**`、`tests/feel/**` | `src/game/gameSession.ts`、`src/gameMain.ts`、`src/game/pinballDirector.ts` |
| verifier | `tools/**`、`Verify/**` | `src/**`、`tests/**` |
| test-player | `Verify/qa/**` | `src/**`、`tests/**`、`tools/**` |
| lead | すべて（共有ファイルは lead が一括で入れる） | — |

## 段取り（並行してよいのは別ディレクトリだけ）

### Phase 1: 並行可（src と tests を触らない、または自分のディレクトリのみ）

- **verifier**: M0 の strip 2 枚（`haulprone #333-349`、`bearhug #171-177`）を開き、`Verify/qa/reading-notes.md` に「カメラカット / 被弾フラッシュ / ポーズの差」を 1 行ずつ分類。既存 PNG を読むだけで `src` を触らない
- **game-port**: M1 の REPORT 修正文を 4 項目、1 項目ずつ lead へ渡す（`src` を触らない）
- **visual-port**: `tests/feel/` に死亡カメラのテストを先に置く（`deathFramingActive` が立ち、`pushDistance(1.25)` / `pushPivot(-0.85)` が入る）。結線は lead が行うので、テストだけ先に準備する
- **rig-port**: 第 1 回。wave 側の `src/rig/**` を持ち込み、`JointSkeletonBuilder` を起動時に呼ぶ配線だけ。ログに `bones ready / hasRest / hasHinges` を出す。ここで止めて報告する

### Phase 2: lead が一括（共有ファイル）

- `src/game/gameSession.ts` に `this.cameraDirector.update(unscaledDeltaTime ?? dt)` を 1 行
- `src/gameMain.ts` の `frame()` に `faceReading()` の呼び出しを 1 行
- Phase 1 のテストを回して M1 を閉じる

### Phase 3: M1 完了後（撮影は直列）

- verifier が乱数固定の 2 回撮影（`src` / `tests` を凍結して実行）
- その後 M2（HUD の実値化は game-port、到達判定は lead が統合）
- M3（19 場面の撮影と compare.png）は M1 / M2 が終わってから一度だけ回す

### Phase 4: M4 / M5

- rig-port: 生ボーン接続の第 2 回以降（`measureJoints` を `?game` に接続 → 差分リスト化 → 1 関節ずつ）
- visual-port: pinball カメラと bearhug 残差
- test-player: 「二人目なし 59.4%」は **M4 の姿勢**に属する（M5 に回さない）

## 食い違った点と lead の判断

| 論点 | 意見 | 判断 |
|---|---|---|
| M0 と M1 を並行させるか | verifier は直列を主張（撮影が結線前後で混ざる） | **M0 の strip 部分だけ並行可**。乱数固定の 2 回撮影は M1 の後に回す。verifier の指摘どおり、撮影対象のコードが変わると「乱数かコードか」を切り分けられないため |
| 共有ファイルを誰が触るか | game-port は予約制、visual-port は lead が一括 | **lead が一括**。1 行の結線のために予約の調整をするより速い |
| 生ボーンをやるか | rig-port は「やる」、M4 の到達条件に「やらないなら明記」を用意済み | **第 1 回（Capture 配線）だけ試す**。そこで骨が揃わなければ「やらない」判断に切り替える |
| QA を回す頻度 | test-player はマイルストーンごと | 採用。ただし M1 の到達判定はテストで足りるので、QA は M2 の後に入れる |
| 「二人目なし 59.4%」の帰属 | test-player は M4（姿勢） | 採用。M5 の残差に混ぜない |

## 事故を減らすための追加ルール

- 作業を始める前に `git status --porcelain` が空であることを確認する。空でなければ lead に報告して止まる
- 撮影・計測の成果物には、必ず `HEAD` のハッシュと実行コマンドを添える
- 同じファイルを 2 人が触ることが分かった時点で、片方は止めて lead に申告する
- 数値の報告には、その数値を出したスクリプトかコマンドを添える（再現できない数値は使わない）
