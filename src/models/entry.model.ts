import { model, Schema } from "mongoose"
import {
  EntryStatus,
  type IEntry,
  type IPlayerEntry,
  type IEntryStatusLog,
  TransactionType,
} from "../types/entry.interface.js"
import { Gender } from "../types/shared.interface.js"
import { JerseySize } from "../types/jersey.interface.js"
import { Remark } from "./shared.model.js"
import Event from "./event.model.js"
import Tournament from "./tournament.model.js"
import { ValidDocument } from "./player.model.js"

const playerEntrySchema = new Schema<IPlayerEntry>(
  {
    firstName: {
      type: String,
      required: true,
    },
    middleName: {
      type: String,
      required: false,
    },
    lastName: {
      type: String,
      required: true,
    },
    suffix: {
      type: String,
      required: false,
    },
    gender: {
      type: String,
      enum: Object.values(Gender),
      required: true,
    },
    birthDate: {
      type: Date,
      required: true,
    },
    phoneNumber: {
      type: String,
      required: true,
    },
    email: {
      type: String,
      required: false,
    },
    jerseySize: {
      type: String,
      enum: Object.values(JerseySize),
      required: false,
    },
    validDocuments: [
      {
        type: ValidDocument,
        required: false,
      },
    ],
  },
  { _id: false }
)

const entryStatusLogSchema = new Schema<IEntryStatusLog>(
  {
    status: {
      type: String,
      enum: Object.values(EntryStatus),
      required: true,
    },
    date: {
      type: Date,
      required: true,
      default: Date.now,
    },
    reason: {
      type: String,
      required: false,
    },
    by: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: false,
    },
  },
  { _id: false }
)

const transactionsSchema = new Schema(
  {
    transactionId: {
      type: String,
      required: false,
    },
    transactionType: {
      type: String,
      enum: Object.values(TransactionType),
      required: true,
    },
    pendingAmount: {
      type: Number,
      required: true,
    },
    amountChanged: {
      type: Number,
      required: true,
    },
    transactionDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  { _id: false, timestamps: false }
)

const entrySchema = new Schema<IEntry>(
  {
    entryNumber: {
      type: String,
      required: false,
      unique: true,
    },
    entryKey: {
      type: String,
      required: false,
      unique: true,
    },
    event: {
      type: Schema.Types.ObjectId,
      ref: "Event",
      required: true,
    },
    club: {
      type: String,
      required: false,
    },
    player1Entry: {
      type: playerEntrySchema,
      required: true,
    },
    player2Entry: {
      type: playerEntrySchema,
      required: false,
    },
    connectedPlayer1: {
      type: Schema.Types.ObjectId,
      ref: "Player",
      required: false,
    },
    connectedPlayer2: {
      type: Schema.Types.ObjectId,
      ref: "Player",
      required: false,
    },
    isInSoftware: {
      type: Boolean,
      required: true,
      default: false,
    },
    isEarlyBird: {
      type: Boolean,
      required: true,
      default: false,
    },
    earlyBirdExpiryDate: {
      type: Date,
      default: null
    },
    statuses: {
      type: [entryStatusLogSchema],
      required: true,
      default: [],
    },
    transactions: {
      type: [transactionsSchema],
      required: false,
    },
    remarks: {
      type: [Remark],
      required: false,
      default: [],
    },
  },
  {
    timestamps: true,
  }
)

// entrySchema.pre("save", async function (next) {
//   const event = await Event.findById(this.event)
//   if (!event) {
//     throw new Error("Event not found")
//   }

//   const tournament = await Tournament.findById(event.tournament)
//   if (!tournament) {
//     throw new Error("Tournament not found")
//   }

//   // Generate entryNumber and entryKey if not present
//   if (!this.entryNumber && !this.entryKey) {
//     try {
//       const entryCount = await Entry.countDocuments({
//         entryNumber: { $regex: tournament.settings.ticket, $options: "i" },
//       })

//       this.entryNumber = `${tournament.settings.ticket}-${(entryCount + 1)
//         .toString()
//         .padStart(5, "0")}`

//       // Ensure entryKey is unique
//       let isUniqueEntryKey = false
//       while (!isUniqueEntryKey) {
//         this.entryKey = Math.random()
//           .toString(36)
//           .substring(2, 10)
//           .toUpperCase()
//         const checkEntryKey = await Entry.findOne({ entryKey: this.entryKey })
//         if (!checkEntryKey) isUniqueEntryKey = true
//       }
//     } catch (error) {
//       throw error
//     }
//   }

//   // Auto check for early bird
//   if (tournament.settings.hasEarlyBird) {
//     const now = new Date()
//     this.isEarlyBird = now <= tournament.dates.earlyBirdRegistrationEnd!
//   }

//   next()
// })

entrySchema.pre("save", async function (next) {
  const event = await Event.findById(this.event)
  if (!event) {
    throw new Error("Event not found")
  }

  const tournament = await Tournament.findById(event.tournament)
  if (!tournament) {
    throw new Error("Tournament not found")
  }

  if (!this.entryNumber && !this.entryKey) {
    try {
      const entryCount = await Entry.countDocuments({
        entryNumber: { $regex: tournament.settings.ticket, $options: "i" },
      })

      this.entryNumber = `${tournament.settings.ticket}-${(entryCount + 1)
        .toString()
        .padStart(5, "0")}`

      let isUniqueEntryKey = false
      while (!isUniqueEntryKey) {
        this.entryKey = Math.random()
          .toString(36)
          .substring(2, 10)
          .toUpperCase()
        const checkEntryKey = await Entry.findOne({ entryKey: this.entryKey })
        if (!checkEntryKey) isUniqueEntryKey = true
      }
    } catch (error) {
      throw error
    }
  }

  console.log('=== MODEL PRE-SAVE HOOK ===');
  console.log('isNew:', this.isNew);
  console.log('isEarlyBird before check:', this.isEarlyBird);
  console.log('tournament.hasEarlyBird:', tournament.settings.hasEarlyBird);
  console.log('earlyBirdRegistrationEnd:', tournament.dates.earlyBirdRegistrationEnd);
  console.log('current date:', new Date());
  console.log('should be early bird:', new Date() <= tournament.dates.earlyBirdRegistrationEnd!);

  if (this.isEarlyBird === undefined) {
    if (tournament.settings.hasEarlyBird) {
      const now = new Date()
      this.isEarlyBird = now <= tournament.dates.earlyBirdRegistrationEnd!
      console.log('Auto-setting isEarlyBird to:', this.isEarlyBird);
    }
  } else {
    console.log('Preserving existing isEarlyBird value:', this.isEarlyBird);
  }

  next()
})

const Entry = model<IEntry>("Entry", entrySchema)

export default Entry