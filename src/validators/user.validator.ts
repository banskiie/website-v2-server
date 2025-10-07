import { z } from "zod"
import User from "../models/user.model.js"
import { Role } from "../types/user.interface.js"

const refine = async ({
  data,
  ctx,
  type,
}: {
  data: any
  ctx: any
  type: "create" | "update"
}) => {
  const isUpdate = type === "update"
  let user = null
  if (isUpdate) user = await User.findById(data._id)

  // Check if email already exists
  const emailExists = await User.exists({ email: data.email })
  if (emailExists && (!isUpdate || data.email !== user?.email)) {
    // If creating a new user, check if email is not taken else if updating, check if email is not taken by other user
    ctx.addIssue({
      code: "custom",
      path: ["email"],
      message: "Email address already exists",
    })
  }

  // Check if username already exists
  const usernameExists = await User.exists({ username: data.username })
  if (usernameExists && (!isUpdate || data.username !== user?.username)) {
    // If creating a new user, check if username is not taken else if updating, check if username is not taken by other user
    ctx.addIssue({
      code: "custom",
      path: ["username"],
      message: "Username already exists",
    })
  }
}

export const CreateUserSchema = z
  .object({
    name: z.string().nonempty("Name is required"),
    email: z.email("Invalid email address"),
    contactNumber: z.string().nonempty("Contact number is required"),
    username: z.string().nonempty("Username is required"),
    role: z
      .enum(Object.values(Role))
      .nonoptional("Role is required")
      .default(Role.ADMIN),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "create" }))

export const UpdateUserSchema = z
  .object({
    _id: z.string().nonempty("User ID is required"),
    name: z.string().nonempty("Name is required").optional(),
    email: z.email("Invalid email address").optional(),
    contactNumber: z.string().nonempty("Contact number is required").optional(),
    username: z.string().nonempty("Username is required").optional(),
    role: z.enum(Object.values(Role)).default(Role.ADMIN).optional(),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "update" }))
