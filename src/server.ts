import express from "express"
import fs from "fs"
import path from "path"
import https from "https"

import cors from "cors"
import cookieParser from "cookie-parser"

import { expressMiddleware } from "@as-integrations/express5"
import { apiLimiter } from "./middlewares/rateLimiter.middleware.js"

import { IP_ADDRESS, PORT } from "./conf/env.js"
import connectDB from "./db/mongodb.js"
import { createApolloServer } from "./conf/apollo.js"
import authorize from "./middlewares/auth.middleware.js"

import type { IContext } from "./types/shared.interface.js"

const app = express()

// 🔐 Load SSL certificates
const key = fs.readFileSync(path.join(process.cwd(), "certs", "server.key"))
const cert = fs.readFileSync(path.join(process.cwd(), "certs", "server.cert"))

// ❗ HTTPS-ONLY server (no HTTP fallback)
const httpsServer = https.createServer({ key, cert }, app)

async function startServer() {
  await connectDB()

  // Bind Apollo to HTTPS
  const server = createApolloServer(httpsServer)
  await server.start()

  app.use(
    "/",
    cors({
      origin: ["https://192.168.6.56:3000", "https://localhost:3000"],
      credentials: true,
    }),
    express.json(),
    express.urlencoded({ extended: false }),
    cookieParser(),
    apiLimiter,
    authorize,
    expressMiddleware(server, {
      context: async ({ req, res }: { req: IContext & any; res: any }) => ({
        user: req.user || null,
        req,
        res,
      }),
    })
  )

  // 🚀 Start ONLY the HTTPS server
  httpsServer.listen(PORT, () => {
    console.log(`🔐 HTTPS-ONLY HRIS API at: https://${IP_ADDRESS}:${PORT}`)
  })
}

startServer()
