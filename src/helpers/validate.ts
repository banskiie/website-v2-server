import { z } from "zod"
import { GraphQLError } from "graphql"
import type { Role } from "../types/user.interface.js"
import { NODE_ENV } from "../conf/env.js"

interface AuthOptions {
  requireSignIn?: boolean
  allowedRoles?: Role[]
}

// Validate Authentication and Role Settings for resolvers
export const validateAuth =
  (options: AuthOptions = {}) =>
  (resolver: any) =>
  async (parent: any, args: any, context: any, info: any) => {
    const { requireSignIn = true, allowedRoles } = options

    // REMOVE FOR TESTING PURPOSES ONLY
    if (
      context.req.headers["user-agent"] &&
      context.req.headers["user-agent"].includes("Postman")
    ) {
      return resolver(parent, args, context, info)
    }

    // Check Sign In is required
    if (requireSignIn && !context.user) {
      throw new GraphQLError("Not authenticated", {
        extensions: { code: "UNAUTHORIZED" },
      })
    }

    // Check role permission for resolver
    if (
      allowedRoles &&
      context.user &&
      !allowedRoles.includes(context.user.role as Role)
    )
      throw new GraphQLError("Invalid authentication permissions", {
        extensions: { code: "FORBIDDEN" },
      })

    return resolver(parent, args, context, info)
  }

// Generic Zod validator for resolvers
export const validateInput =
  (schema: z.ZodSchema) =>
  (resolver: any) =>
  async (parent: any, args: any, context: any, info: any) => {
    try {
      // If args has input variable insert it to parse else args
      await schema.parseAsync(args.input || args)
      return resolver(parent, args, context, info)
    } catch (error: any) {
      if (error.name === "ZodError" && Array.isArray(error.issues)) {
        throw new GraphQLError("Input validation failed", {
          extensions: {
            code: "VALIDATION_ERROR",
            fields: error.issues.map((e: any) => ({
              path: e.path.join("."),
              message: e.message,
            })),
          },
        })
      }
      throw error
    }
  }

export const compose =
  (...v: Function[]) =>
  (resolver: any) =>
    v.reduceRight((acc, fn) => fn(acc), resolver)
