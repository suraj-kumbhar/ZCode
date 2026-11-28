const { getDefaultConfig } = require("@expo/metro-config");

const config = getDefaultConfig(__dirname);

// Fork-side (@zcode/mobile): the ported protocol layer (packages/web) uses TypeScript-style
// ".js" import specifiers (e.g. "#src/web-remote-control/contract.js" backed by contract.ts).
// TypeScript and Vitest map ".js" to ".ts" sources; Metro does not. This resolver adds that
// fallback so the ported graph bundles unchanged.
const defaultResolveRequest = config.resolver.resolveRequest;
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
    throw error;
  }
};

module.exports = config;
