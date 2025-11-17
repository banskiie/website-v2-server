import type { ObjectId } from "mongoose"
import { Document } from "mongoose"
import type { IPlayer } from "./player.interface.js"

export interface IVideo extends Document {
  _id: ObjectId
  title: string
  players?: IPlayer[]
  dateUploaded: Date
}

export interface IVideoInput extends Request {
  _id?: ObjectId
  title: string
  players?: ObjectId[]
  dateUploaded: Date
}
