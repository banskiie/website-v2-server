import { z } from "zod"
import User from "../models/user.model.js"
import { Role } from "../types/user.interface.js"

export const CreateUserSchema = z
  .object({
    name: z.string().nonempty("Name is required"),
    email: z.email("Invalid email address"),
    contactNumber: z.string().nonempty("Contact number is required"),
    username: z.string().nonempty("Username is required"),
    role: z
      .enum(Object.values(Role))
      .nonoptional("Invalid Role")
      .default(Role.ADMIN),
  })
  .superRefine(async (val, ctx) => {
    // Check if email or username already exists
    if (await User.exists({ email: val.email })) {
      ctx.addIssue({
        code: "custom",
        path: ["email"],
        message: "Email address already exists",
      })
    }
    // Check if username already exists
    if (await User.exists({ username: val.username })) {
      ctx.addIssue({
        code: "custom",
        path: ["username"],
        message: "Username already exists",
      })
    }
  })

export const UpdateUserSchema = z
  .object({
    _id: z.string().nonempty("User ID is required"),
    name: z.string().nonempty("Name is required").optional(),
    email: z.email("Invalid email address").optional(),
    contactNumber: z.string().nonempty("Contact number is required").optional(),
    username: z.string().nonempty("Username is required").optional(),
    role: z.enum(Object.values(Role)).default(Role.ADMIN).optional(),
  })
  .superRefine(async (val, ctx) => {
    const user = await User.findById(val._id)
    // Check if email or username already exists except for the current user
    if (
      (await User.exists({ email: val.email })) &&
      val.email !== user?.email
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["email"],
        message: "Email address already exists",
      })
    }
    // Check if username already exists except for the current user
    if (
      (await User.exists({ username: val.username })) &&
      val.username !== user?.username
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["username"],
        message: "Username already exists",
      })
    }
  })
