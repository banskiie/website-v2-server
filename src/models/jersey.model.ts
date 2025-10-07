import { model, Schema } from "mongoose"
import {
  JerseyStatus,
  JerseySize,
  type IJersey,
  type IJerseyStatusLog,
} from "../types/jersey.interface.js"

const JerseyStatusLogSchema = new Schema<IJerseyStatusLog>(
  {
    status: {
      type: String,
      enum: Object.values(JerseyStatus),
      required: true,
    },
    dateUpdated: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
)

const Jersey = new Schema<IJersey>(
  {
    size: {
      type: String,
      enum: Object.values(JerseySize),
      required: true,
    },
    statuses: [JerseyStatusLogSchema],
    player: { type: Schema.Types.ObjectId, ref: "Player", required: true },
    tournament: {
      type: Schema.Types.ObjectId,
      ref: "Tournament",
      required: true,
    },
  },
  { timestamps: true }
)

export default model<IJersey>("Jersey", Jersey)
