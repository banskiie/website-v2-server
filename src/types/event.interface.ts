import type { ObjectId, Types } from "mongoose"
import { Document } from "mongoose"
import type { ITournament } from "./tournament.interface.js"

export enum EventGender {
  MALE = "MALE",
  FEMALE = "FEMALE",
  MIXED = "MIXED",
  NO_GENDER = "NO_GENDER"
}

export enum EventType {
  SINGLES = "SINGLES",
  DOUBLES = "DOUBLES",
}

export enum EventLocation {
  LOCAL = "LOCAL",
  NATIONAL = "NATIONAL",
  MINDANAO = "MINDANAO",
  INTERNATIONAL = "INTERNATIONAL",
}

export enum EventCurrency {
  PHP = "PHP",
  USD = "USD",
}

export interface IEvent extends Document {
  _id: Types.ObjectId
  name: string
  gender: EventGender
  type: EventType
  maxEntries: number
  pricePerPlayer: number
  earlyBirdPricePerPlayer?: number
  currency: EventCurrency
  location: EventLocation
  maxAge?: number
  minAge?: number
  tournament: ITournament
  isClosed: boolean
}

export interface IEventInput extends Request {
  _id: Types.ObjectId
  name: string
  gender: EventGender
  type: EventType
  pricePerPlayer: number
  earlyBirdPricePerPlayer?: number
  currency: EventCurrency
  location: EventLocation
  maxAge?: number
  minAge?: number
  tournament: Types.ObjectId
  isClosed: boolean
  maxEntries: number
}
