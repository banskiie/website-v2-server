import { model, Schema } from "mongoose"
import {
  type ITournament,
  type ITournamentBanks,
  type ITournamentDates,
  type ITournamentSettings,
} from "../types/tournament.interface.js"

const TournamentSettings = new Schema<ITournamentSettings>(
  {
    hasEarlyBird: { type: Boolean, default: false },
    hasFreeJersey: { type: Boolean, default: false },
    hasGuidelines: { type: Boolean, default: false },
    ticket: { type: String, required: true, unique: true },
    maxEntriesPerPlayer: { type: Number, required: true, default: 0 },
  },
  {
    _id: false,
  }
)

const TournamentDates = new Schema<ITournamentDates>(
  {
    registrationStart: { type: Date, required: true },
    registrationEnd: { type: Date, required: true },
    earlyBirdRegistrationEnd: { type: Date, required: false },
    earlyBirdPaymentEnd: { type: Date, required: false },
    registrationPaymentEnd: { type: Date, required: true },
    tournamentStart: { type: Date, required: true },
    tournamentEnd: { type: Date, required: true },
  },
  {
    _id: false,
  }
)

const TournamentBanks = new Schema<ITournamentBanks>(
  {
    name: { type: String, required: true },
    accountNumber: { type: String, required: true },
    imageURL: { type: String, required: false },
  },
  { _id: false }
)

const Tournament = new Schema<ITournament>(
  {
    name: { type: String, required: true, unique: true },
    settings: { type: TournamentSettings, required: true },
    dates: { type: TournamentDates, required: true },
    banks: { type: [TournamentBanks], required: true },
    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: true,
  }
)

export default model<ITournament>("Tournament", Tournament)
