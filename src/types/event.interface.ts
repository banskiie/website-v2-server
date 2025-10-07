import type { ObjectId } from "mongoose"
import { Document } from "mongoose"
import type { ITournament } from "./tournament.interface.js"

export enum EventGender {
  MALE = "MALE",
  FEMALE = "FEMALE",
  MIXED = "MIXED",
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
  _id: ObjectId
  name: string
  gender: EventGender
  type: EventType
  maxEntries: number
  pricePerPlayer: number
  earlyBirdPricePerPlayer?: number
  currency: EventCurrency
  location: EventLocation
  maxValidBirthday?: Date
  minValidBirthday?: Date
  tournament: ITournament
  isDissolved: boolean
  isActive: boolean
}

export interface IEventInput extends Request {
  _id: ObjectId
  name: string
  gender: EventGender
  type: EventType
  pricePerPlayer: number
  earlyBirdPricePerPlayer?: number
  currency: EventCurrency
  location: EventLocation
  maxValidBirthday?: Date
  minValidBirthday?: Date
  tournament: ObjectId
  isDissolved: boolean
  maxEntries: number
  isActive: boolean
}
