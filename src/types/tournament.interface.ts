import type { ObjectId, Types } from "mongoose"
import { Document } from "mongoose"

export interface ITournamentSettings {
  hasEarlyBird: boolean
  hasFreeJersey: boolean
  hasGuidelines: boolean
  ticket: string // Example: "V8"
  maxEntriesPerPlayer: number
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
  _id: Types.ObjectId
  name: string
  settings: ITournamentSettings
  dates: ITournamentDates
  banks: ITournamentBanks[]
  isActive: boolean
}

export interface ICreateTournamentInput extends Request {
  _id?: Types.ObjectId
  name: string
  settings: ITournamentSettings
  dates: ITournamentDates
  banks: ITournamentBanks[]
  isActive: boolean
}

export interface IUpdateTournamentInput extends Request {
  _id: Types.ObjectId
  name?: string
  settings?: Partial<ITournamentSettings>
  dates?: Partial<ITournamentDates>
  banks?: ITournamentBanks[]
  isActive?: boolean
}
