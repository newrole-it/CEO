const { REPO_ROOT, loadRootEnv } = require("./scripts/root-env.js")
const { workspacePackages } = require("./scripts/workspace-packages.js")

// .env lives in the repository root, next to every app (scripts/root-env.js).
loadRootEnv()

/** "Find work" is on: both JOB_SEARCH_URL and JOB_SEARCH_TOKEN set, as in jobSearchConfig(). */
function jobSearchOn() {
  const url = process.env.JOB_SEARCH_URL?.trim().replace(/\/+$/, "")
  return Boolean(url && process.env.JOB_SEARCH_TOKEN?.trim())
}

// Same-origin frames stay allowed: the CV editor shows an uploaded PDF from /api/cv in an iframe.
const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'",
  },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  // Browsers ignore this header over plain http, so a local install on 127.0.0.1 is unaffected.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
]

/** @type {import('next').NextConfig} */
const nextConfig = {
  typedRoutes: false,
  // The repository root, so the build traces the workspace packages this app is made of.
  outputFileTracingRoot: REPO_ROOT,
  // The workspace packages ship TypeScript source (packages/*/README.md); Next compiles them here.
  transpilePackages: workspacePackages(),
  // next dev would otherwise write AGENTS.md into the checkout on every start.
  agentRules: false,
  // Bundled, sodium-native looks for its prebuilt binary next to the route chunk and does not find
  // it, so password sign-in fails in a production build. Loaded from node_modules it works.
  // unpdf loads pdf.js by a computed path, which webpack can only warn about when bundling it.
  serverExternalPackages: ["sodium-native", "secure-password", "unpdf"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }]
  },
  // An offer used to live under /jobs, next to the feed of indexed offers. Links in older CVs,
  // bookmarks and Claude's earlier replies still point there.
  async redirects() {
    return [
      { source: "/jobs/saved", destination: "/offers", permanent: false },
      { source: "/jobs/:id/cv", destination: "/offers/:id/cv", permanent: false },
      { source: "/jobs/:id", destination: "/offers/:id", permanent: false },
      // /jobs itself is "Find work" when the jobs lab is on: redirects run before pages, so this
      // one would hide it. The switch is jobSearchConfig's (src/server/job-search/client.ts).
      ...(jobSearchOn() ? [] : [{ source: "/jobs", destination: "/offers", permanent: false }]),
    ]
  },
}

module.exports = nextConfig
