// The frontend bundle Grafana loads: dist/module.js as an AMD module, with React, Grafana's
// packages and the libraries Grafana shares left external. Everything else (@ouo11y/kit and
// @rrweb/replay) is bundled.
//
// @ouo11y/kit is built from this repository's libs/ouo-kit/src until 0.3.0 (the seekable
// player: SeekHandle, marks) is on npm; then depend on "@ouo11y/kit": "^0.3.0" and drop the
// alias here and the paths in tsconfig.json. Its imports resolve in this package's
// node_modules first. The Go backend is built after this into the same dist/, which is
// cleaned here except for its gpx_ binaries.
import CopyPlugin from 'copy-webpack-plugin';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const { id } = JSON.parse(fs.readFileSync(path.join(here, 'src/plugin.json'), 'utf8'));
const { version } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));

export default (_env, argv) => ({
  mode: argv.mode ?? 'production',
  context: here,
  entry: './src/module.tsx',
  devtool: argv.mode === 'development' ? 'eval-source-map' : 'source-map',
  output: {
    path: path.join(here, 'dist'),
    filename: 'module.js',
    library: { type: 'amd' },
    publicPath: `public/plugins/${id}/`,
    uniqueName: id,
    clean: { keep: /^gpx_/ },
  },
  externals: [
    'react',
    'react-dom',
    'react/jsx-runtime',
    'rxjs',
    'lodash',
    '@emotion/css',
    '@emotion/react',
    /^@grafana\/(data|runtime|ui)/,
  ],
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
    alias: { '@ouo11y/kit$': path.join(here, '../../libs/ouo-kit/src/index.ts') },
    modules: [path.join(here, 'node_modules'), 'node_modules'],
  },
  module: {
    rules: [
      {
        test: /\.[tj]sx?$/,
        exclude: /node_modules/, // libs/ouo-kit/src is compiled with the app
        use: {
          loader: 'swc-loader',
          options: {
            jsc: {
              parser: { syntax: 'typescript', tsx: true },
              transform: { react: { runtime: 'automatic' } },
              target: 'es2022',
            },
          },
        },
      },
    ],
  },
  optimization: { splitChunks: false },
  performance: { hints: false },
  plugins: [
    new CopyPlugin({
      patterns: [
        {
          from: 'src/plugin.json',
          to: '.',
          transform: (b) =>
            b.toString().replace('%VERSION%', version).replace('%TODAY%', new Date().toISOString().slice(0, 10)),
        },
        { from: 'src/img', to: 'img' },
        { from: 'README.md', to: '.' },
      ],
    }),
  ],
});
