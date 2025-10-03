import { mergeResolvers, mergeTypeDefs } from "@graphql-tools/merge"

// Schemas
import userSchema from "./schemas/user.schema.js"
import sharedSchema from "./schemas/shared.schema.js"
import authSchema from "./schemas/auth.schema.js"

// Resolvers
import userResolvers from "./resolvers/user.resolvers.js"
import authResolvers from "./resolvers/auth.resolvers.js"

const resolvers = mergeResolvers([authResolvers, userResolvers])
const typeDefs = mergeTypeDefs([authSchema, sharedSchema, userSchema])

export { resolvers, typeDefs }
