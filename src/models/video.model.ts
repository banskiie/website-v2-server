import { model, Schema } from "mongoose"
import { type IComment, type IVideo } from "../types/video.interface.js"

const Comment = new Schema<IComment>(
  {
    content: { type: String, required: true },
    by: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  {
    _id: false,
  },
)

const Video = new Schema<IVideo>(
  {
    title: {
      type: String,
      required: true,
    },
    youtubeUrl: { type: String, required: true },
    youtubeId: { type: String, required: true },
    players: [{ type: Schema.Types.ObjectId, ref: "Player" }],
    dateUploaded: {
      type: Date,
      required: true,
    },
    description: {
      type: String,
      required: false,
    },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: false },
  },
  { timestamps: true },
)

export default model<IVideo>("Video", Video)
