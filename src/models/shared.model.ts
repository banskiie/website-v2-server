import { Schema } from "mongoose"
import type { IRemark } from "../types/shared.interface.js"

export const Remark = new Schema<IRemark>(
  {
    remark: {
      type: String,
      required: true,
      minlength: 2,
      maxlength: 500,
      trim: true,
    },
    date: {
      type: Date,
      default: Date.now,
    },
    by: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  {
    _id: false,
  }
)
