import { mergeResolvers, mergeTypeDefs } from "@graphql-tools/merge"

// Schemas
import authSchema from "./schemas/auth.schema.js"
import sharedSchema from "./schemas/shared.schema.js"
import tournamentSchema from "./schemas/tournament.schema.js"
import userSchema from "./schemas/user.schema.js"

// Resolvers
import authResolvers from "./resolvers/auth.resolvers.js"
import tournamentResolvers from "./resolvers/tournament.resolvers.js"
import userResolvers from "./resolvers/user.resolvers.js"

const resolvers = mergeResolvers([
  authResolvers,
  userResolvers,
  tournamentResolvers,
])
const typeDefs = mergeTypeDefs([
  authSchema,
  sharedSchema,
  userSchema,
  tournamentSchema,
])

export { resolvers, typeDefs }
