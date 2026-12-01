// Playwright の Chromium 実行ファイルの解決をここに集約する。
// PLAYWRIGHT_CHROMIUM が指すもの → このリポジトリの想定インストール先 → Playwright の既定、の順で使う。
// 環境変数が壊れている（存在しないパス）ときは黙って既定へ落とさず、stderr にだけ警告を出す。
import fs from 'node:fs';

export const DEFAULT_CHROMIUM = 'C:\\Users\\neoen\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe';

/** launch() に渡す executablePath。見つからなければ null（Playwright の既定に任せる）。 */
export function chromiumExecutable() {
  const fromEnv = process.env.PLAYWRIGHT_CHROMIUM;
  if (fromEnv) {
    if (fs.existsSync(fromEnv)) return fromEnv;
    console.error(`! PLAYWRIGHT_CHROMIUM の実行ファイルが無い: ${fromEnv}（想定インストール先へ切り替える）`);
  }
  return fs.existsSync(DEFAULT_CHROMIUM) ? DEFAULT_CHROMIUM : null;
}

/** chromium.launch() にそのまま渡せるオプション。 */
export function chromiumLaunchOptions(options = {}) {
  const executablePath = chromiumExecutable();
  return executablePath ? { ...options, executablePath } : { ...options };
}
