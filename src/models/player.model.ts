import { model, Schema } from "mongoose"
import {
  PlayerLevel,
  ValidDocumentType,
  type ILevel,
  type IPlayer,
  type IValidDocument,
} from "../types/player.interface.js"
import { Gender } from "../types/shared.interface.js"

const Level = new Schema<ILevel>(
  {
    level: {
      type: String,
      enum: Object.values(PlayerLevel),
      required: true,
    },
    dateLevelled: { type: Date, required: true },
  },
  { _id: false }
)

export const ValidDocument = new Schema<IValidDocument>(
  {
    documentURL: { type: String, required: true },
    documentType: {
      type: String,
      enum: Object.values(ValidDocumentType),
      required: true,
    },
    dateUploaded: { type: Date, required: true },
  },
  { _id: false }
)

const Player = new Schema<IPlayer>(
  {
    firstName: { type: String, required: true },
    middleName: { type: String },
    lastName: { type: String, required: true },
    gender: {
      type: String,
      enum: Object.values(Gender),
      default: Gender.MALE,
    },
    suffix: { type: String },
    email: { type: String, required: false },
    phoneNumber: { type: String, required: false },
    birthDate: { type: Date, required: true },
    levels: [Level],
    validDocuments: [ValidDocument],
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
)

export default model<IPlayer>("Player", Player)