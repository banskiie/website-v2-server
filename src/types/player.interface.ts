import { Types } from "mongoose"
import { Document } from "mongoose"
import type { Gender } from "./shared.interface.js"

export enum PlayerLevel {
  BEGINNER = "BEGINNER",
  G = "G",
  F = "F",
  E = "E",
  D = "D",
  C = "C",
  B = "B",
  A = "A",
  ADVANCED = "ADVANCED",
  OPEN = "OPEN",
}

export enum ValidDocumentType {
  BIRTH_CERTIFICATE = "BIRTH_CERTIFICATE",
  BRGY_CERTIFICATE = "BRGY_CERTIFICATE",
  SCHOOL_ID = "SCHOOL_ID",
  EMPLOYEE_ID = "EMPLOYEE_ID",
  DRIVERS_LICENSE = "DRIVERS_LICENSE",
  SSS_ID = "SSS_ID",
  PHILHEALTH_ID = "PHILHEALTH_ID",
  TIN_ID = "TIN_ID",
  PASSPORT = "PASSPORT",
  UMID_ID = "UMID_ID",
  PRC_ID = "PRC_ID",
  NATIONAL_ID = "NATIONAL_ID",
  OTHERS = "OTHERS",
}

export interface ILevel {
  level: PlayerLevel
  dateLevelled: Date
}

export interface IValidDocument {
  documentURL: string
  documentType: ValidDocumentType
  dateUploaded: Date
}

export interface IPlayer extends Document {
  _id: Types.ObjectId
  firstName: string
  middleName?: string
  lastName: string
  suffix?: string
  gender: Gender
  birthDate: Date
  email?: string
  phoneNumber?: string
  levels: ILevel[]
  validDocuments: IValidDocument[]
  isActive: boolean
}

export interface IUpdateLevelInput {
  _id: Types.ObjectId | string
  level: PlayerLevel
  dateLevelled: Date
}

export interface IPlayerInput extends Request {
  _id: Types.ObjectId
  firstName: string
  middleName?: string
  lastName: string
  suffix?: string
  gender: Gender
  birthDate: Date
  email?: string
  phoneNumber?: string
  levels: ILevel[]
  validDocuments: IValidDocument[]
}
