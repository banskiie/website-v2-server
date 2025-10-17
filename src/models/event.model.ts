import { model, Schema } from "mongoose"
import {
  EventCurrency,
  EventGender,
  EventLocation,
  EventType,
  type IEvent,
} from "../types/event.interface.js"

const Event = new Schema<IEvent>(
  {
    name: {
      type: String,
      required: true,
      minlength: 2,
      maxlength: 50,
      trim: true,
    },
    gender: {
      type: String,
      enum: Object.values(EventGender),
      default: EventGender.MALE,
    },
    type: {
      type: String,
      enum: Object.values(EventType),
      default: EventType.SINGLES,
    },
    pricePerPlayer: { type: Number, min: 0, required: true },
    earlyBirdPricePerPlayer: { type: Number, min: 0 },
    currency: {
      type: String,
      enum: Object.values(EventCurrency),
      default: EventCurrency.PHP,
    },
    location: {
      type: String,
      enum: Object.values(EventLocation),
      default: EventLocation.NATIONAL,
    },
    maxAge: { type: Number, min: 0, required: false },
    minAge: { type: Number, min: 0, required: false },
    tournament: {
      type: Schema.Types.ObjectId,
      ref: "Tournament",
      required: true,
    },
    isDissolved: { type: Boolean, default: false },
    maxEntries: { type: Number, min: 0, required: true },
    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: true,
  }
)

export default model<IEvent>("Event", Event)
