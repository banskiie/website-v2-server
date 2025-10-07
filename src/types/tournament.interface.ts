import type { ObjectId } from "mongoose"
import { Document } from "mongoose"

export interface ITournamentSettings {
  hasEarlyBird: boolean
  hasFreeJersey: boolean
  ticket: string // Example: "V8"
}

export interface ITournamentDates {
  registrationStart: Date
  registrationEnd: Date
  earlyBirdRegistrationEnd?: Date
  earlyBirdPaymentEnd?: Date
  registrationPaymentEnd: Date
  tournamentStart: Date
  tournamentEnd: Date
}

export interface ITournamentBanks {
  name: string
  accountNumber: string
  imageURL?: string
}

export interface ITournament extends Document {
  _id: ObjectId
  name: string
  settings: ITournamentSettings
  dates: ITournamentDates
  banks: ITournamentBanks[]
  isActive: boolean
}

export interface ITournamentInput extends Request {
  _id?: ObjectId
  name: string
  settings: ITournamentSettings
  dates: ITournamentDates
  banks: ITournamentBanks[]
  isActive: boolean
}
