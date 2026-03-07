import express from "express"
import fs from "fs"
import path from "path"
import https from "https"
import http from "http" // <-- Add this

import cors from "cors"
import cookieParser from "cookie-parser"

import { expressMiddleware } from "@as-integrations/express5"
import { apiLimiter } from "./middlewares/rateLimiter.middleware.js"

import { IP_ADDRESS, PORT, CLIENT_URL } from "./conf/env.js"
import connectDB from "./db/mongodb.js"
import { createApolloServer } from "./conf/apollo.js"
import authorize from "./middlewares/auth.middleware.js"

import type { IContext } from "./types/shared.interface.js"
import "./jobs/scheduler.js"

const app = express()

// // 🔐 Load SSL certificates
// const key = fs.readFileSync(path.join(process.cwd(), "certs", "server.key"))
// const cert = fs.readFileSync(path.join(process.cwd(), "certs", "server.cert"))

// // ❗ HTTPS-ONLY server (no HTTP fallback)
// const httpsServer = https.createServer({ key, cert }, app)
// const HTTPS_PORT = Number(PORT) + 1 // Or use a fixed port like 8080

// HTTP backup server
const httpServer = http.createServer(app)

async function startServer() {
  await connectDB()

  // Bind Apollo to HTTPS
  const server = createApolloServer(httpServer)
  await server.start()

  app.use(
    cors({
      origin: CLIENT_URL,
      credentials: true,
    }),
  )
  app.use(express.json())
  app.use(express.urlencoded({ extended: false }))
  app.use(cookieParser())
  app.use(apiLimiter)

  app.use(
    "/",
    authorize,
    expressMiddleware(server, {
      context: async ({ req, res }: { req: IContext & any; res: any }) => {
        return {
          user: req.user || null,
          req,
          res,
        }
      },
    }),
  )

  // 🚀 Start the HTTP backup server
  httpServer.listen(PORT, Number(IP_ADDRESS), () => {
    console.log(`🌐 HTTP HRIS API at: http://${IP_ADDRESS}:${PORT}`)
    // console.log('⏰ Early bird expiry scheduler should now be running...')
  })
}

startServer()
