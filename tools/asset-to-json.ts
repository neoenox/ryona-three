// Unity の RyonaConfig.asset を src/game/config/RyonaConfig.json へ書き出す。
//
//   npm run config:import                     # 既定の場所（隣の ryona-action）から読む
//   node tools/asset-to-json.ts <asset> [out]  # 場所を指定する
//
// Unity 側で値を調整したら、これを流して JSON を更新する。JSON に無い項目は TS 側の既定値
// （= C# の初期化子の値）になる。Unity と同じ振る舞い。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUnityAsset } from './unityYaml.ts';

const here = dirname(fileURLToPath(import.meta.url));
const defaultAsset = resolve(here, '../../ryona-action/MioPrototype/Assets/RyonaGame/Resources/RyonaConfig.asset');
const defaultOut = resolve(here, '../src/game/config/RyonaConfig.json');

const assetPath = resolve(process.argv[2] ?? defaultAsset);
const outPath = resolve(process.argv[3] ?? defaultOut);

const data = parseUnityAsset(readFileSync(assetPath, 'utf8'));
writeFileSync(outPath, JSON.stringify(data, null, 2) + '\n');
const sections = Object.keys(data);
console.log(`書き出した: ${outPath}`);
console.log(`  元: ${assetPath}`);
console.log(`  節: ${sections.length ? sections.join(', ') : '（なし。すべて既定値）'}`);
