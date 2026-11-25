// RyonaConfig の移植と、.asset → JSON の書き出しのテスト（Unity 側には単体テストが無いので仕様から書いた）。
import { describe, expect, test } from 'vitest';
import { RyonaConfig, mergeConfig } from '../../src/game/config/ryonaConfig';
import assetJson from '../../src/game/config/RyonaConfig.json';
import { parseUnityAsset } from '../../tools/unityYaml';

// Unity が書き出す形（RyonaConfig.asset の冒頭と同じ）
const SAMPLE_ASSET = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!114 &11400000
MonoBehaviour:
  m_ObjectHideFlags: 0
  m_Script: {fileID: 11500000, guid: f2123f1714e946945ae661fa6b090e7c, type: 3}
  m_Name: RyonaConfig
  m_EditorClassIdentifier: Ryona.Game::Ryona.Game.RyonaConfig
  Camera:
    PivotOffset: {x: 0, y: 1.6, z: -0.25}
    Distance: 4.5
    BeltMode: 0
  Enemy:
    MaxHp: 60
    TelegraphColor: {r: 1, g: 0.5, b: 0, a: 1}
  Grapple:
    AnkleMashInputs: 10
`;

describe('Unity の .asset を読む', () => {
  test('入れ子のマップ・フロー形式・数値を読み、Unity の管理項目（m_）は捨てる', () => {
    const data = parseUnityAsset(SAMPLE_ASSET);
    expect(data).toEqual({
      Camera: { PivotOffset: { x: 0, y: 1.6, z: -0.25 }, Distance: 4.5, BeltMode: 0 },
      Enemy: { MaxHp: 60, TelegraphColor: { r: 1, g: 0.5, b: 0, a: 1 } },
      Grapple: { AnkleMashInputs: 10 },
    });
  });

  test('Windows の改行（CRLF）でも読める', () => {
    expect(parseUnityAsset(SAMPLE_ASSET.replace(/\n/g, '\r\n'))).toEqual(parseUnityAsset(SAMPLE_ASSET));
  });

  test('扱っていない形は誤読せずに例外にする', () => {
    const withList = SAMPLE_ASSET + '  Waves:\n  - 1\n  - 2\n';
    expect(() => parseUnityAsset(withList)).toThrow(/リスト/);
    expect(() => parseUnityAsset('foo: 1\n')).toThrow(/MonoBehaviour/);
    expect(() => parseUnityAsset(SAMPLE_ASSET + '     Odd: 1\n')).toThrow(/字下げ/);
  });
});

describe('既定値に重ねる', () => {
  test('アセットにある項目だけ上書きし、無い項目は既定値のまま', () => {
    const warnings: string[] = [];
    const c = mergeConfig(parseUnityAsset(SAMPLE_ASSET), warnings);
    expect(warnings).toEqual([]);
    expect(c.Camera.Distance).toBe(4.5);
    expect(c.Camera.PivotOffset).toEqual({ x: 0, y: 1.6, z: -0.25 });
    expect(c.Camera.MinDistance, '無い項目は既定値').toBe(1.2);
    expect(c.Enemy.MaxHp).toBe(60);
    expect(c.Enemy.TelegraphColor).toEqual({ r: 1, g: 0.5, b: 0, a: 1 });
    expect(c.Enemy.TelegraphStartColor, '無い Color は既定値').toEqual({ r: 0.45, g: 0.45, b: 0.45, a: 1 });
    expect(c.Grapple.AnkleMashInputs).toBe(10);
    expect(c.Feel.HitHitStop, '無い節は既定値').toBe(0.065);
  });

  test('Unity の bool（0 / 1）を bool に直す', () => {
    const c = mergeConfig(parseUnityAsset(SAMPLE_ASSET));
    expect(c.Camera.BeltMode).toBe(false);
    expect(c.Motor.BeltFacing).toBe(true);
    expect(mergeConfig({ Camera: { BeltMode: 1 } }).Camera.BeltMode).toBe(true);
  });

  test('Vector3 の成分が欠けていれば、その成分だけ既定値', () => {
    expect(mergeConfig({ Camera: { PivotOffset: { y: 2 } } }).Camera.PivotOffset).toEqual({ x: 0, y: 2, z: 0 });
  });

  test('C# 側に無い項目・型が違う値は捨てて警告する', () => {
    const warnings: string[] = [];
    const c = mergeConfig({ Camera: { Distance: 'far', OldField: 3 }, Removed: { A: 1 } }, warnings);
    expect(c.Camera.Distance).toBe(5.2);
    expect(warnings).toEqual([
      '型が違う: Camera.Distance（数値に "far"）',
      '未知の項目: Camera.OldField',
      '未知の項目: Removed',
    ]);
  });

  test('既定値は毎回新しいオブジェクト（書き換えが他へ漏れない）', () => {
    const a = RyonaConfig.defaults();
    a.Enemy.MaxHp = 1;
    a.Camera.PivotOffset.y = 9;
    const b = RyonaConfig.defaults();
    expect(b.Enemy.MaxHp).toBe(48);
    expect(b.Camera.PivotOffset.y).toBe(1.45);
  });
});

describe('いまの RyonaConfig.json（Unity の RyonaConfig.asset から書き出したもの）', () => {
  test('警告なしで読める', () => {
    const warnings: string[] = [];
    mergeConfig(assetJson, warnings);
    expect(warnings).toEqual([]);
  });

  test('2026-11-23 時点のアセットは C# の初期化子と同じ値（Camera の節だけが保存されている）', () => {
    // アセットの値を Unity 側で変えたらここが落ちる。そのときは config:import で JSON を更新し、この期待を書き直す。
    expect(RyonaConfig.instance).toEqual(RyonaConfig.defaults());
    expect(Object.keys(assetJson)).toEqual(['Camera']);
  });

  test('移行時点の値（AGENTS.md / コードのコメントで根拠のあるもの）', () => {
    const c = RyonaConfig.instance;
    expect(c.Enemy.MaxHp, '3 体 × 100 では倒しきれないため低め').toBe(48);
    expect(c.Group.MaxAttackers, 'SPEC §5 の上限は 2').toBe(2);
    expect(c.Grapple.AnkleMashInputs).toBe(8);
    expect(c.Camera.BeltMode).toBe(true);
  });
});

describe('実行時の扱い', () => {
  test('敵ごとのコピーはアセットを書き換えない（Unity の EnemySettings.Clone）', () => {
    const copy = RyonaConfig.cloneEnemy();
    copy.MaxHp = 999;
    copy.TelegraphColor.r = 0;
    expect(RyonaConfig.instance.Enemy.MaxHp).toBe(48);
    expect(RyonaConfig.instance.Enemy.TelegraphColor.r).toBe(1);
  });

  test('変更の購読と解除（Unity の OnConfigChanged）', () => {
    const seen: number[] = [];
    const off = RyonaConfig.onChanged(c => seen.push(c.Enemy.MaxHp));
    const changed = RyonaConfig.defaults();
    changed.Enemy.MaxHp = 70;
    RyonaConfig.notifyChanged(changed);
    off();
    RyonaConfig.notifyChanged(changed);
    expect(seen).toEqual([70]);
  });

  test('差し替えと読み直し', () => {
    const custom = RyonaConfig.defaults();
    custom.Camera.Distance = 3;
    RyonaConfig.setInstance(custom);
    expect(RyonaConfig.instance.Camera.Distance).toBe(3);
    RyonaConfig.setInstance(null);
    expect(RyonaConfig.instance.Camera.Distance).toBe(5.2);
  });
});
