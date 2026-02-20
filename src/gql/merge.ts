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
import refundSchema from "./schemas/refund.schema.js"
import logSchema from "./schemas/log.schema.js"
import conversationMessageSchema from "./schemas/conversation-message.schema.js"

// Resolvers
import authResolvers from "./resolvers/auth.resolver.js"
import entryResolvers from "./resolvers/entry.resolver.js"
import eventResolvers from "./resolvers/event.resolver.js"
import jerseyResolvers from "./resolvers/jersey.resolver.js"
import paymentResolvers from "./resolvers/payment.resolver.js"
import playerResolvers from "./resolvers/player.resolver.js"
import tournamentResolvers from "./resolvers/tournament.resolver.js"
import userResolvers from "./resolvers/user.resolver.js"
import ticketResolvers from "./resolvers/ticket.resolver.js"
import videoResolvers from "./resolvers/video.resolver.js"
import refundResolvers from "./resolvers/refund.resolver.js"
import logsResolvers from "./resolvers/logs.resolver.js"
import conversationMessageResolvers from "./resolvers/conversation-message.resolver.js"

const resolvers = mergeResolvers([
  authResolvers,
  tournamentResolvers,
  userResolvers,
  eventResolvers,
  playerResolvers,
  videoResolvers,
  jerseyResolvers,
  entryResolvers,
  paymentResolvers,
  // ticketResolvers,
  refundResolvers,
  logsResolvers,
  conversationMessageResolvers,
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
  // ticketSchema,
  videoSchema,
  refundSchema,
  logSchema,
  conversationMessageSchema,
])

export { resolvers, typeDefs }
