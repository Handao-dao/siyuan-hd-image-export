const path = require("path");
const CopyPlugin = require("copy-webpack-plugin");

module.exports = {
  entry: "./src/index.ts",
  output: {
    path: path.resolve(__dirname, "dist"),
    filename: "index.js",
    library: {
      type: "commonjs2",
      export: "default"
    },
    clean: true
  },
  resolve: {
    extensions: [".ts", ".js"]
  },
  externals: {
    siyuan: "siyuan"
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        loader: "esbuild-loader",
        options: {
          loader: "ts",
          target: "es2020"
        }
      }
    ]
  },
  plugins: [
    new CopyPlugin({
      patterns: [
        { from: "plugin.json", to: "plugin.json" },
        { from: "README.md", to: "README.md" },
        { from: "LICENSE", to: "LICENSE", toType: "file" },
        { from: "icon.png", to: "icon.png", noErrorOnMissing: true },
        { from: "preview.png", to: "preview.png", noErrorOnMissing: true },
        { from: "fonts", to: "fonts", noErrorOnMissing: true }
      ]
    })
  ],
  optimization: {
    minimize: false
  }
};
