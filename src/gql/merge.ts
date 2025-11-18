import { mergeResolvers, mergeTypeDefs } from "@graphql-tools/merge"

// Schemas
import authSchema from "./schemas/auth.schema.js"
import entrySchema from "./schemas/entry.schema.js"
import eventSchema from "./schemas/event.schema.js"
import jerseySchema from "./schemas/jersey.schema.js"
import paymentSchema from "./schemas/payment.schema.js"
import playerSchema from "./schemas/player.schema.js"
import sharedSchema from "./schemas/shared.schema.js"
import tournamentSchema from "./schemas/tournament.schema.js"
import userSchema from "./schemas/user.schema.js"
import ticketSchema from "./schemas/ticket.schema.js"
import videoSchema from "./schemas/video.schema.js"

// Resolvers
import authResolver from "./resolvers/auth.resolver.js"
import entryResolver from "./resolvers/entry.resolver.js"
import eventResolver from "./resolvers/event.resolver.js"
import jerseyResolver from "./resolvers/jersey.resolver.js"
import paymentResolver from "./resolvers/payment.resolver.js"
import playerResolver from "./resolvers/player.resolver.js"
import tournamentResolver from "./resolvers/tournament.resolver.js"
import userResolver from "./resolvers/user.resolver.js"
import ticketResolver from "./resolvers/ticket.resolver.js"
import videoResolver from "./resolvers/video.resolver.js"

const resolvers = mergeResolvers([
  authResolver,
  tournamentResolver,
  userResolver,
  eventResolver,
  playerResolver,
  videoResolver,
  jerseyResolver,
  entryResolver,
  paymentResolver,
  ticketResolver,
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
  paymentSchema,
  ticketSchema,
  videoSchema,
])

export { resolvers, typeDefs }
