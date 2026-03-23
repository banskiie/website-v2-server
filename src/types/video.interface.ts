import type { ObjectId, Types } from "mongoose"
import { Document } from "mongoose"
import type { IPlayer } from "./player.interface.js"
import type { IUser } from "./user.interface.js"

export interface IComment {
  content: string
  by: IUser
}

export interface IVideo extends Document {
  _id: Types.ObjectId
  title: string
  youtubeId: string
  youtubeUrl: string
  description?: string
  players?: IPlayer[]
  dateUploaded: Date
  uploadedBy?: IUser
}

export interface IVideoInput extends Request {
  _id?: Types.ObjectId
  title: string
  youtubeId: string
  youtubeUrl: string
  players?: Types.ObjectId[]
  description?: string
  dateUploaded: Date
  uploadedBy?: Types.ObjectId
}
