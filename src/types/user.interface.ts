import type { ObjectId, Types } from "mongoose"
import { Document } from "mongoose"

export enum Role {
  ADMIN = "ADMIN",
  ORGANIZER = "ORGANIZER",
  LEVELLER = "LEVELLER",
  SUPPORT = "SUPPORT",
  ACCOUNTING = "ACCOUNTING",
}

export interface IDevice {
  ip: string
  browser: string
  os: string
  device: string
  userAgent: string
  refreshToken: string | null
  lastLogin: Date
  lastLogout: Date | null
}

export interface IUser extends Document {
  _id: Types.ObjectId
  name: string
  email: string
  contactNumber: string
  username: string
  password: string
  role: Role
  devices: IDevice[]
  isActive: boolean
}

export interface IUserInput extends Request {
  _id?: Types.ObjectId
  name: string
  email: string
  contactNumber: string
  username: string
  password: string
  role: Role
  devices: IDevice[]
  isActive: boolean
}