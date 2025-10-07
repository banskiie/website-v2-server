import { mergeResolvers, mergeTypeDefs } from "@graphql-tools/merge"

// Schemas
import authSchema from "./schemas/auth.schema.js"
import sharedSchema from "./schemas/shared.schema.js"
import tournamentSchema from "./schemas/tournament.schema.js"
import userSchema from "./schemas/user.schema.js"
import eventSchema from "./schemas/event.schema.js"

// Resolvers
import authResolver from "./resolvers/auth.resolver.js"
import tournamentResolver from "./resolvers/tournament.resolver.js"
import userResolver from "./resolvers/user.resolver.js"
import eventResolver from "./resolvers/event.resolver.js"

const resolvers = mergeResolvers([
  authResolver,
  tournamentResolver,
  userResolver,
  eventResolver,
])

const typeDefs = mergeTypeDefs([
  authSchema,
  sharedSchema,
  userSchema,
  tournamentSchema,
  eventSchema,
])

export { resolvers, typeDefs }
