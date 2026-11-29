const path = require("node:path");
const { getDefaultConfig } = require("@expo/metro-config");

const config = getDefaultConfig(__dirname);

// Fork-side (@zcode/mobile): the ported protocol layer (packages/web) uses TypeScript-style
// ".js" import specifiers (e.g. "#src/web-remote-control/contract.js" backed by contract.ts).
// TypeScript and Vitest map ".js" to ".ts" sources; Metro does not. This resolver adds that
// fallback so the ported graph bundles unchanged.
//
// The workspace bridge path also pulls in @zcode/ui's session store, whose internal imports
// use the package-local "@/..." alias (tsconfig paths: "./src/*" then "../../packages/ui/src/*").
// Metro does not read tsconfig paths, so mirror that chain here as fallbacks.
const defaultResolveRequest = config.resolver.resolveRequest;
const ALIAS_ROOTS = [path.resolve(__dirname, "src"), path.resolve(__dirname, "../../packages/ui/src")];
config.resolver.resolveRequest = (context, spec, platform) => {
  try {
    return defaultResolveRequest
      ? defaultResolveRequest(context, spec, platform)
      : context.resolveRequest(context, spec, platform);
  } catch (error) {
    if (spec.endsWith(".js") || spec.endsWith(".mjs")) {
      for (const ext of [".ts", ".tsx"]) {
        try {
          return context.resolveRequest(context, spec.replace(/\.(m?js)$/, ext), platform);
        } catch {
          // try next extension
        }
      }
    }
    if (spec.startsWith("@/")) {
      const rest = spec.slice(2);
      for (const aliasRoot of ALIAS_ROOTS) {
        for (const ext of ["", ".ts", ".tsx", ".js", ".jsx"]) {
          try {
            return context.resolveRequest(context, path.join(aliasRoot, rest + ext), platform);
          } catch {
            // try next root/extension
          }
        }
      }
    }
    throw error;
  }
};

module.exports = config;
