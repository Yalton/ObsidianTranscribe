import esbuild from "esbuild";

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  outfile: "main.js",
  format: "cjs",
  platform: "browser",
  target: "es2022",
  external: ["obsidian"],
  sourcemap: production ? false : "inline",
  define: {
    "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development"),
  },
});

if (watch) {
  await context.watch();
} else {
  await context.rebuild();
  await context.dispose();
}
