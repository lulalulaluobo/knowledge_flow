import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");
const options = {
  entryPoints: ["src/main.ts"],
  outfile: "main.js",
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  target: "es2021",
  sourcemap: watch ? "inline" : false,
  minify: !watch,
};

if (watch) {
  await (await context(options)).watch();
} else {
  await build(options);
}
