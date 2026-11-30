import { defineConfig } from 'vite';

// base: './' でビルドする。index.html からの相対で JS とアセットを読むので、
// https://example.com/ryona/ のようなサブパスに置いても、ルート（/assets/...）を探して 404 にならない。
// dev では Vite が '/' に読み替える（相対 base はビルド専用）。
export default defineConfig({
  base: './',
});
