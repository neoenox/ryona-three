// Unity の ScriptableObject アセット（.asset、YAML 1.1）から、フィールドの値だけを取り出す。
// Unity が書き出す形に絞った小さな読み取り器（汎用の YAML パーサではない）:
//   - 2 スペースずつ深くなる入れ子のマップ
//   - 1 行のフロー形式のマップ（Vector3 / Color: {x: 0, y: 1.45, z: 0}）
//   - 数値・文字列のスカラー（bool は 0 / 1 の数値で来る。型は読む側が既定値から決める）
// リスト（- 項目）や複数行の文字列など、ここで扱わない形が出てきたら黙って誤読せずに例外にする。
// Node（node tools/asset-to-json.ts）からも、vitest からも読めるよう、型注釈だけの TS で書く。

export type YamlValue = number | string | YamlMap;
export interface YamlMap { [key: string]: YamlValue }

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function scalar(text: string): YamlValue {
  const t = text.trim();
  if (NUMBER.test(t)) return Number(t);
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) return t.slice(1, -1);
  return t;
}

function flowMap(text: string, lineNo: number): YamlMap {
  const inner = text.trim().slice(1, -1).trim();
  const out: YamlMap = {};
  if (!inner) return out;
  for (const part of inner.split(',')) {
    const i = part.indexOf(':');
    if (i < 0) throw new Error(`${lineNo} 行目: フロー形式のマップを読めない: ${text}`);
    out[part.slice(0, i).trim()] = scalar(part.slice(i + 1));
  }
  return out;
}

/**
 * .asset の本文から、MonoBehaviour のフィールドを入れ子のオブジェクトで返す。
 * Unity 自身の管理項目（m_ で始まるもの）は除く。
 */
export function parseUnityAsset(text: string): YamlMap {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(l => /^MonoBehaviour:\s*$/.test(l));
  if (start < 0) throw new Error('MonoBehaviour: の節が見つからない（ScriptableObject のアセットではない？）');

  const root: YamlMap = {};
  // [そのマップの字下げ, マップ]
  const stack: [number, YamlMap][] = [[2, root]];

  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    if (line.trim() === '') continue;
    if (/^---/.test(line)) break; // 次のオブジェクト
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (body.startsWith('- ')) throw new Error(`${lineNo} 行目: リストは扱っていない: ${body}`);

    const m = /^([^:{}]+):(?:\s+(.*))?$/.exec(body);
    if (!m) throw new Error(`${lineNo} 行目: 読めない行: ${body}`);
    const key = m[1].trim();
    const rest = (m[2] ?? '').trim();

    while (stack.length > 1 && indent < stack[stack.length - 1][0]) stack.pop();
    const [depth, parent] = stack[stack.length - 1];
    if (indent !== depth) throw new Error(`${lineNo} 行目: 字下げが合わない（${indent}、期待 ${depth}）: ${body}`);

    if (rest === '') {
      const child: YamlMap = {};
      parent[key] = child;
      stack.push([indent + 2, child]);
    } else if (rest.startsWith('{')) {
      if (!rest.endsWith('}')) throw new Error(`${lineNo} 行目: 複数行のフロー形式は扱っていない: ${body}`);
      parent[key] = flowMap(rest, lineNo);
    } else if (rest.startsWith('[') || rest.startsWith('|') || rest.startsWith('>')) {
      throw new Error(`${lineNo} 行目: この形は扱っていない: ${body}`);
    } else {
      parent[key] = scalar(rest);
    }
  }

  for (const k of Object.keys(root)) if (k.startsWith('m_')) delete root[k];
  return root;
}
