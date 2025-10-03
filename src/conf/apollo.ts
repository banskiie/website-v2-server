import { ApolloServer } from "@apollo/server"
import { ApolloServerPluginDrainHttpServer } from "@apollo/server/plugin/drainHttpServer"
import http from "http"
import { typeDefs, resolvers } from "../gql/merge.js"
import { WebSocketServer } from "ws"
import { useServer } from "../../node_modules/graphql-ws/dist/use/ws.js"
import { makeExecutableSchema } from "@graphql-tools/schema"

export const createApolloServer = (httpServer: http.Server) => {
  httpServer.on("listening", () => {
    console.log("📖 Apollo Server is ready...")
  })

  const schema = makeExecutableSchema({ typeDefs, resolvers })
  const wsServer = new WebSocketServer({
    server: httpServer,
    path: "/subscriptions",
  })

  const serverCleanup = useServer({ schema }, wsServer)

  return new ApolloServer<{ token?: string }>({
    schema,
    plugins: [
      ApolloServerPluginDrainHttpServer({ httpServer }),
      {
        async serverWillStart() {
          return {
            async drainServer() {
              await serverCleanup.dispose()
            },
          }
        },
      },
    ],
  })
}
