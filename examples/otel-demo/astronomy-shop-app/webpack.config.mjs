// The frontend bundles Grafana loads, as AMD modules: dist/module.js (the app) and
// dist/datasource/module.js (the nested datasource), with React, Grafana's packages and the
// libraries Grafana shares left external. Everything else (@ouo11y/kit and its
// @rrweb/replay) is bundled. The Go backend is built by the Dockerfile.
import CopyPlugin from 'copy-webpack-plugin';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const { id } = JSON.parse(fs.readFileSync(path.join(here, 'src/plugin.json'), 'utf8'));
const { version } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));

export default (_env, argv) => ({
  mode: argv.mode ?? 'production',
  context: here,
  entry: { module: './src/module.tsx', 'datasource/module': './src/datasource/module.ts' },
  devtool: argv.mode === 'development' ? 'eval-source-map' : 'source-map',
  output: {
    path: path.join(here, 'dist'),
    filename: '[name].js',
    library: { type: 'amd' },
    publicPath: `public/plugins/${id}/`,
    uniqueName: id,
    clean: true,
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
  },
  module: {
    rules: [
      {
        test: /\.[tj]sx?$/,
        exclude: /node_modules/,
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
        {
          from: 'src/datasource/plugin.json',
          to: 'datasource',
          transform: (b) =>
            b.toString().replace('%VERSION%', version).replace('%TODAY%', new Date().toISOString().slice(0, 10)),
        },
        { from: 'src/img', to: 'img' },
        // The datasource's logo: Grafana serves a nested plugin's files under its own id.
        { from: 'src/img', to: 'datasource/img' },
        { from: 'README.md', to: '.' },
      ],
    }),
  ],
});
