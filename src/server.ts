import express from "express"
import http from "http"

import cors from "cors"
import cookieParser from "cookie-parser"
// Middlewares
import { expressMiddleware } from "@as-integrations/express5"
import { apiLimiter } from "./middlewares/rateLimiter.middleware.js"
// Env
import { IP_ADDRESS, PORT, CLIENT_URL, NODE_ENV } from "./conf/env.js"
// DB
import connectDB from "./db/mongodb.js"
// Apollo
import { createApolloServer } from "./conf/apollo.js"
import authorize from "./middlewares/auth.middleware.js"
import type { IContext } from "./types/shared.interface.js"

const app = express()
const httpServer = http.createServer(app)

async function startServer() {
  await connectDB()

  const server = createApolloServer(httpServer)
  await server.start()

  app.use(
    "/",
    cors<cors.CorsRequest>({
      origin: ["http://192.168.6.56:3000", "http://192.168.6.64:3000"],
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
    })
  )

  // Start HTTP
  await new Promise<void>((resolve) =>
    httpServer.listen({ port: PORT }, resolve)
  )
  console.log(`🌐 HRIS API ready at: http://${IP_ADDRESS}:${PORT}`)
}

startServer()
