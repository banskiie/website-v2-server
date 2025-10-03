import { mergeResolvers, mergeTypeDefs } from "@graphql-tools/merge"

// Schemas
import userSchema from "./schemas/user.schema.js"

// Resolvers
import userResolvers from "./resolvers/user.resolvers.js"

const resolvers = mergeResolvers([userResolvers])
const typeDefs = mergeTypeDefs([userSchema])

export { resolvers, typeDefs }
