import { mergeResolvers, mergeTypeDefs } from "@graphql-tools/merge"

// Schemas
import authSchema from "./schemas/auth.schema.js"
import sharedSchema from "./schemas/shared.schema.js"
import tournamentSchema from "./schemas/tournament.schema.js"
import userSchema from "./schemas/user.schema.js"
import eventSchema from "./schemas/event.schema.js"
import playerSchema from "./schemas/player.schema.js"
import jerseySchema from "./schemas/jersey.schema.js"
import entrySchema from "./schemas/entry.schema.js"

// Resolvers
import authResolver from "./resolvers/auth.resolver.js"
import tournamentResolver from "./resolvers/tournament.resolver.js"
import userResolver from "./resolvers/user.resolver.js"
import eventResolver from "./resolvers/event.resolver.js"
import playerResolver from "./resolvers/player.resolver.js"
import jerseyResolver from "./resolvers/jersey.resolver.js"
import entryResolver from "./resolvers/entry.resolver.js"

const resolvers = mergeResolvers([
  authResolver,
  tournamentResolver,
  userResolver,
  eventResolver,
  playerResolver,
  jerseyResolver,
  entryResolver,
])

const typeDefs = mergeTypeDefs([
  authSchema,
  sharedSchema,
  userSchema,
  tournamentSchema,
  eventSchema,
  playerSchema,
  jerseySchema,
  entrySchema,
])

export { resolvers, typeDefs }
