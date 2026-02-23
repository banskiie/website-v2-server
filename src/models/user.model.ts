import { model, Schema } from "mongoose"
import { Role, type IDevice, type IUser } from "../types/user.interface.js"
import bcrypt from "bcryptjs"

const Device = new Schema<IDevice>(
  {
    ip: { type: String, required: true },
    browser: { type: String, required: true },
    os: { type: String, required: true },
    device: { type: String, required: true },
    userAgent: { type: String, required: true },
    refreshToken: { type: String, required: false, default: null },
    lastLogin: { type: Date, required: true, default: Date.now },
    lastLogout: { type: Date, required: false, default: null },
  },
  { _id: false },
)

const User = new Schema<IUser>(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: false },
    contactNumber: { type: String, required: true },
    username: { type: String, required: true, unique: true },
    role: {
      type: String,
      enum: Object.values(Role),
      default: Role.ADMIN,
    },
    devices: [Device],
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
)

User.pre("save", async function (next) {
  if (!this.password) {
    this.password = await bcrypt.hash(this.username, 10)
  }
  next()
})

export default model<IUser>("User", User)
