import { model, Schema } from "mongoose"
import { type IVideo } from "../types/video.interface.js"

const Video = new Schema<IVideo>(
  {
    title: {
      type: String,
      required: true,
    },
    players: [{ type: Schema.Types.ObjectId, ref: "Player" }],
    dateUploaded: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
)

export default model<IVideo>("Video", Video)
