import { z } from "zod"
import User from "../models/user.model.js"
import bcrypt from "bcryptjs"

export const SignInSchema = z
  .object({
    username: z.string().nonempty("Username is required"),
    password: z
      .string("Password is required")
      .min(6, "Password too short - should be 6 chars minimum")
      .trim(),
    rememberMe: z.boolean(),
  })
  .superRefine(async (val, ctx) => {
    const user = await User.findOne({ username: val.username })
    if (!user) {
      ctx.addIssue({
        code: "custom",
        path: ["username"],
        message: "User not found",
      })
    }

    // If user exists check password
    if (user && val.username && val.password) {
      const isSame = await bcrypt.compare(val.password, user?.password)
      if (!isSame) {
        ctx.addIssue({
          code: "custom",
          message: "Invalid password",
          path: ["password"],
        })
      }
    }
  })
