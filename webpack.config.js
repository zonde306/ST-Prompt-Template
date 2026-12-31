import { resolve as _resolve } from 'path';
import TerserPlugin from 'terser-webpack-plugin';



const serverConfig = {
    devtool: 'source-map',
    target: 'browserslist',
    // Only the extension entry exports a library. Monaco also compiles standalone workers.
    entry: {
        main: { import: './src/index.ts', library: { type: 'module', export: 'default' } },
    },
    output: {
        path: _resolve('.', 'dist'),
        filename: 'index.js',
        module: true,
    },
    resolve: {
        extensions: ['.ts', '.js'],
    },
    module: {
        rules: [
            {
                test: /\.ts$/,
                use: [
                    {
                        loader: 'babel-loader',
                        options: {
                            sourceMaps: true,
                        },
                    },
                ],
                exclude: /node_modules/,
            },
            {
                test: /\.js/,
                exclude: /node_modules/,
                // package.json uses "type": "module"; legacy UMD scripts still rely on require().
                type: 'javascript/auto',
                options: {
                    cacheDirectory: true,
                    presets: [
                        ['@babel/preset-env', { 'modules': false }],
                    ],
                    sourceMaps: true,
                },
                loader: 'babel-loader',
            },
            {
                test: /\.css$/,
                oneOf: [
                    {
                        include: /node_modules[\\/]monaco-editor/,
                        use: ['style-loader', 'css-loader'],
                    },
                    {
                        exclude: /node_modules[\\/]monaco-editor/,
                        use: [
                            'style-loader',
                            {
                                loader: 'css-loader',
                                options: {
                                },
                            },
                        ],
                    },
                ],
            },
        ],
    },
    experiments: {
        outputModule: true,
    },
    optimization: {
        minimizer: [
            new TerserPlugin({
                extractComments: false,
                terserOptions: {
                    format: {
                        comments: false,
                    },
                },
            }),
        ],
        /*
        splitChunks: {
            cacheGroups: {
                monacoEditor: {
                    test: /[\\/]node_modules[\\/]monaco-editor[\\/]/,
                    name: 'monaco-editor',
                    chunks: 'all',
                    priority: 20,
                    enforce: true,
                },
            },
        },
        */
    },
    externalsType: 'module',
    externals: function ({ context, request }, callback) {
        if (request.includes('node_modules') || context.includes('node_modules')) {
            return callback();
        }
        if (request.startsWith('../../') || request.includes('libs/')) {
            if (context.search(/(\/|\\)src\1/) > 0)
                return callback(null, request.substring(3));
            return callback(null, request);
        } else if (request.startsWith('https://') || request.startsWith('http://')) {
            return callback(null, request);
        }
        callback();
    },
};

export default [serverConfig];
