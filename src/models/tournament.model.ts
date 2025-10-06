import { model, Schema } from "mongoose"
import {
  type ITournament,
  type ITournamentBanks,
  type ITournamentDates,
  type ITournamentSettings,
} from "../types/tournament.interface.js"

const TournamentSettings = new Schema<ITournamentSettings>({
  hasEarlyBird: { type: Boolean, default: false },
  hasFreeJersey: { type: Boolean, default: false },
  ticket: { type: String, required: true, unique: true },
})

const TournamentDates = new Schema<ITournamentDates>({
  registrationStart: { type: Date, required: true },
  registrationEnd: { type: Date, required: true },
  earlyBirdRegistrationEnd: { type: Date, required: false },
  earlyBirdPaymentEnd: { type: Date, required: false },
  registrationPaymentEnd: { type: Date, required: true },
  tournamentStart: { type: Date, required: true },
  tournamentEnd: { type: Date, required: true },
})

const TournamentBanks = new Schema<ITournamentBanks>({
  name: { type: String, required: true },
  accountNumber: { type: String, required: true },
  image: { type: String, required: false },
})

const Tournament = new Schema<ITournament>({
  name: { type: String, required: true, unique: true },
  settings: TournamentSettings,
  dates: TournamentDates,
  banks: [TournamentBanks],
  isActive: { type: Boolean, default: true },
})

export default model<ITournament>("Tournament", Tournament)
