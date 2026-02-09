import { model, Schema } from "mongoose";
import type { ILog } from "../types/logs.interface.js";

const Log = new Schema<ILog>(
    {
        user: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true
        },
        action: {
            type: String,
            required: true
        }
    },
    { timestamps: true }
)

export default model<ILog>("Log", Log)