const path = require("node:path")
const { REPO_ROOT, loadRootEnv } = require("./scripts/root-env.js")
const { workspacePackages } = require("./scripts/workspace-packages.js")

// .env lives in the repository root, next to every app (scripts/root-env.js).
loadRootEnv()

/** @type {import('next').NextConfig} */
module.exports = {
  // next dev would otherwise write AGENTS.md into the checkout on every start.
  agentRules: false,
  outputFileTracingRoot: REPO_ROOT,
  // The packages ship TypeScript source; Next compiles them with the app.
  transpilePackages: workspacePackages(),
  // @newrole/jobs-lab-db re-exports its generated Prisma client by a relative path
  // (../node_modules/.prisma/client), which Next does not keep external the way it keeps
  // @prisma/client. Bundled, the client's __dirname no longer holds schema.prisma and the query
  // engine, and `new PrismaClient()` throws "schema.prisma could not be found". Required at run
  // time from where it was generated, it finds both.
  webpack(config, { isServer }) {
    if (isServer) {
      config.externals.push(({ context, request }, callback) => {
        if (context && request && /[\\/]\.prisma[\\/]client$/.test(request)) {
          return callback(null, `commonjs ${path.resolve(context, request)}`)
        }
        callback()
      })
    }
    return config
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ]
  },
}
