import express from "express"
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
const httpServer = http.createServer(app)

async function startServer() {
  await connectDB()

  // Bind Apollo to HTTPS
  const server = createApolloServer(httpServer)
  await server.start()

  app.use(
    "/",
    cors({
      origin: [CLIENT_URL!, "https://www.c-one.ph", "https://192.168.6.56:3000", "http://192.168.1.95:3000",  "http://192.168.6.56:3000"],
      credentials: true,
    }),
    express.json(),
    express.urlencoded({ extended: false }),
    cookieParser(),
    apiLimiter,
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
  })
}

startServer()
