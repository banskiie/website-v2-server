import type { ObjectId } from "mongoose"
import { Document } from "mongoose"

enum Role {
  ADMIN = "ADMIN",
  ORGANIZER = "ORGANIZER",
  USER = "USER",
  APPROVER = "APPROVER",
  SUPPORT = "SUPPORT",
  ACCOUNTING = "ACCOUNTING",
}

export interface IUser extends Document {
  _id: ObjectId
  name: string
  email: string
  contactNumber: string
  username: string
  password: string
  role: Role
  isActive: boolean
}

export interface IBranchInput extends Request {
  _id?: ObjectId
  name: string
  email: string
  contactNumber: string
  username: string
  password: string
  role: Role
  isActive: boolean
}
