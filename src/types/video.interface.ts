import type { ObjectId } from "mongoose"
import { Document } from "mongoose"
import type { IPlayer } from "./player.interface.js"
import type { IUser } from "./user.interface.js"

export interface IComment {
  content: string
  by: IUser
}

export interface IVideo extends Document {
  _id: ObjectId
  title: string
  youtubeId: string
  youtubeUrl: string
  players?: IPlayer[]
  dateUploaded: Date
  uploadedBy?: IUser
  comments?: IComment[]
}

export interface IVideoInput extends Request {
  _id?: ObjectId
  title: string
  youtubeId: string
  youtubeUrl: string
  players?: ObjectId[]
  dateUploaded: Date
  uploadedBy?: ObjectId
  comments?: IComment[]
}
